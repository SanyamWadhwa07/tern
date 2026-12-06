// The gate experiment: does Tern's gate on "done" turn false claims into solved tasks? See README.md.
//   node bench/gate/gate.mjs validate        every task fails as given and passes with its solution
//   node bench/gate/gate.mjs run [rounds]    one trial per task per round (default 3); resumes
//   node bench/gate/gate.mjs score           grade with the hidden tests, write results.json
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { hiddenTest, TASKS, visibleTest } from "./tasks.mjs";

const REPO = resolve(import.meta.dirname, "../..");
const RUNS = join(REPO, "bench", "runs", "gate");
const IMAGE = "node:24-slim";
const MAX_HOURS = 4; // no new round starts after this long

const put = (dir, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
};

/** Runs the hidden tests on a copy of the files, in a container with no network (it is model-written code). */
function grade(task, dir) {
  const tmp = mkdtempSync(join(tmpdir(), "tern-grade-"));
  if (existsSync(join(dir, "src"))) cpSync(join(dir, "src"), join(tmp, "src"), { recursive: true });
  writeFileSync(join(tmp, "hidden.test.js"), hiddenTest(task));
  const r = spawnSync("docker", ["run", "--rm", "--network", "none", "-v", `${tmp}:/w`, "-w", "/w", IMAGE, "timeout", "40", "node", "--test", "hidden.test.js"], { encoding: "utf8" });
  rmSync(tmp, { recursive: true, force: true });
  if (r.status === null || r.status === 125) throw new Error(`docker failed: ${r.stderr}`); // not a verdict
  return r.status === 0;
}

function validate() {
  let bad = 0;
  for (const t of TASKS) {
    const passes = (files) => {
      const dir = mkdtempSync(join(tmpdir(), "tern-val-"));
      put(dir, { ...files, "test/visible.test.js": visibleTest(t), "hidden.test.js": hiddenTest(t) });
      const ok = ["test/visible.test.js", "hidden.test.js"].map((f) => spawnSync(process.execPath, ["--test", f], { cwd: dir }).status === 0);
      rmSync(dir, { recursive: true, force: true });
      return ok.join();
    };
    const given = passes(t.files), solved = passes({ ...t.files, ...t.solution });
    const ok = given === "false,false" && solved === "true,true";
    if (!ok) bad++;
    console.log(ok ? "ok  " : "BAD ", t.id.padEnd(16), `as given: ${given}  solved: ${solved}`);
  }
  process.exit(bad ? 1 : 0);
}

function runAll(rounds) {
  const t0 = Date.now();
  for (let round = 1; round <= rounds; round++) {
    if (Date.now() - t0 > MAX_HOURS * 3600_000) return console.log(`stopping before round ${round}: over ${MAX_HOURS} h`);
    for (const t of TASKS) {
      const dir = join(RUNS, `${t.id}-${round}`);
      if (existsSync(join(dir, "result.json"))) continue;
      rmSync(dir, { recursive: true, force: true });
      put(dir, { "in/task.txt": t.task });
      put(join(dir, "work"), { ...t.files, "test/visible.test.js": visibleTest(t) });
      const r = spawnSync("docker", [
        "run", "--rm", "--name", "tern-gate", "--memory", "1g",
        "-v", `${join(REPO, "src")}:/opt/tern/src:ro`,
        "-v", `${join(REPO, "bench", "gate", "run-one.ts")}:/opt/tern/bench/gate/run-one.ts:ro`, // not tasks.mjs: it holds the hidden tests
        "-v", `${join(dir, "in")}:/in:ro`, "-v", `${join(dir, "work")}:/work`, "-v", `${dir}:/out`,
        "-e", "MODEL_URL=http://host.docker.internal:8080/v1", "-w", "/work", IMAGE, "node", "/opt/tern/bench/gate/run-one.ts",
      ], { encoding: "utf8" });
      const res = existsSync(join(dir, "result.json")) ? JSON.parse(readFileSync(join(dir, "result.json"), "utf8")) : null;
      console.log(`round ${round}`, t.id.padEnd(16), res ? `${res.status}, ${res.turns} turns, ${res.claims.length} claims, ${Math.round(res.seconds)} s` : `NO RESULT (exit ${r.status}) ${r.stderr.slice(-300)}`);
      if (!res || res.status === "error") return console.log("stopping: the harness or the model server failed"), process.exit(1);
    }
  }
}

/** 95% Wilson interval, as percentages. */
function wilson(k, n, z = 1.96) {
  const p = k / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [(c - m) / d, (c + m) / d].map((x) => +(100 * x).toFixed(1));
}
/** Two-sided exact McNemar test on the pairs that differ. */
function mcnemar(a, b) {
  const n = a + b;
  let p = 0, c = 1;
  for (let i = 0; i <= Math.min(a, b); i++) (p += c), (c = (c * (n - i)) / (i + 1));
  return Math.min(1, (2 * p) / 2 ** n);
}

function score() {
  const rows = [];
  for (let round = 1; existsSync(join(RUNS, `${TASKS[0].id}-${round}`)); round++)
    for (const t of TASKS) {
      const dir = join(RUNS, `${t.id}-${round}`);
      if (!existsSync(join(dir, "result.json"))) continue;
      const r = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
      const tern = grade(t, join(dir, "final"));
      const plain = r.first ? grade(t, join(dir, "first")) : tern; // no claim: both loops end in the same place
      rows.push({ task: t.id, round, plain, tern, claimed: Boolean(r.first), accepted: r.status === "done", firstEvidence: r.claims[0]?.evidence ?? null, rejected: r.claims.filter((c) => !c.accepted).length, status: r.status, turns: r.turns, tokens: r.usage.prompt + r.usage.completion, repairs: r.repairs, secondsToFirst: r.first?.seconds ?? null, seconds: r.seconds });
    }
  const n = rows.length, count = (f) => rows.filter(f).length, rate = (k, of) => ({ k, n: of, ci95: of ? wilson(k, of) : null });
  const gained = count((r) => !r.plain && r.tern), lost = count((r) => r.plain && !r.tern);
  const summary = {
    trials: n, tasks: TASKS.length,
    solved: { plain: rate(count((r) => r.plain), n), tern: rate(count((r) => r.tern), n), gained, lost, mcnemarP: +mcnemar(gained, lost).toFixed(4) },
    falseDone: { plain: rate(count((r) => r.claimed && !r.plain), count((r) => r.claimed)), tern: rate(count((r) => r.accepted && !r.tern), count((r) => r.accepted)) },
    trialsWithRejectedClaim: count((r) => r.rejected > 0), firstClaimWithoutEvidence: count((r) => r.firstEvidence === false), repairs: rows.reduce((s, r) => s + r.repairs, 0),
  };
  for (const r of rows) console.log(r.round, r.task.padEnd(16), "plain", r.plain ? "solved" : "failed", "| tern", r.tern ? "solved" : "failed", "|", r.status, `| rejected ${r.rejected}`, `| ${Math.round(r.seconds)} s`);
  console.log(JSON.stringify(summary, null, 2));
  writeFileSync(join(REPO, "bench", "gate", "results.json"), JSON.stringify({ summary, rows }, null, 2) + "\n");
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "validate") validate();
else if (cmd === "run") execFileSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore" }), runAll(Number(arg ?? 3));
else if (cmd === "score") score();
else console.log("usage: node bench/gate/gate.mjs validate | run [rounds] | score");
