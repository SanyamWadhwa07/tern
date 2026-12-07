// tern report and tern doctor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/agent.ts";
import { doctorLines, liveCheck } from "../src/doctor.ts";
import { Llm } from "../src/llm.ts";
import { type PastRun, pastRuns, reportLines } from "../src/report.ts";
import { scriptedModel } from "./fake.ts";

test("a run counts its commands, its edits and why edits were rejected", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "tern-metrics-"));
  writeFileSync(join(cwd, "a.txt"), "one\n");
  writeFileSync(join(cwd, "test.txt"), "t\n");
  const edit = (args: object) => ({ calls: [{ name: "edit", args: { path: "a.txt", text: "x", ...args } }] });
  const m = scriptedModel([edit({ start: "1" }), edit({ start: "9:ab" }), edit({ path: "test.txt" }), edit({}), { calls: [{ name: "bash", args: { command: "echo hi" } }] }, { calls: [{ name: "done", args: {} }] }]);
  const { metrics } = await run({ llm: new Llm({ baseUrl: "http://fake/v1", model: "m", fetch: m.fetch }), task: "t", cwd, protect: ["test.txt"] });
  assert.deepEqual(metrics.edits, { strategy: "anchor", applied: 1, rejected: { format: 1, not_found: 1, refused: 1 } });
  assert.equal(metrics.commands, 1);
  assert.ok(metrics.ms >= metrics.modelMs && metrics.modelMs >= 0);
});

const past = (o: Partial<PastRun>): PastRun => ({ model: "qwen", cwd: "/r", startedAt: "2026-12-07T10:00:00.000Z", task: "Fix the parser", status: "done", turns: 5, usage: { prompt: 9000, completion: 1000 }, ...o });
const metrics = (ms: number, applied: number, format: number): PastRun["metrics"] => ({ ms, modelMs: ms, commands: 1, edits: { strategy: "anchor", applied, rejected: { format } } });

test("report: newest runs first, then totals per model", () => {
  const home = mkdtempSync(join(tmpdir(), "tern-runs-"));
  const save = (id: string, r?: PastRun) => {
    mkdirSync(join(home, id));
    if (r) writeFileSync(join(home, id, "result.json"), JSON.stringify(r));
  };
  save("1", past({})); // from before metrics existed
  save("2", past({ metrics: metrics(90_000, 2, 1), outcome: "rolled_back" }));
  save("3", past({ model: "gpt", status: "time_limit", usage: { prompt: 400, completion: 100, cost: 0.02 }, metrics: metrics(5000, 0, 0) }));
  save("4"); // still running
  const runs = pastRuns(home);
  assert.deepEqual(runs.map((r) => r.model), ["gpt", "qwen", "qwen"]);
  const lines = reportLines(runs);
  assert.match(lines[1], /time limit +5 +500 +5s +0\/0 +gpt +Fix the parser$/);
  assert.match(lines[2], /done, undone +5 +10\.0k +1m30 +2\/3 +qwen/);
  assert.match(lines[3], /done +5 +10\.0k +- +- +qwen/);
  assert.ok(lines.some((l) => /^gpt +1 +0 +500 +5s +- +\$0\.0200$/.test(l)));
  assert.ok(lines.some((l) => /^qwen +2 +2 +10\.0k +1m30 +1 of 3 +-$/.test(l)));
  assert.deepEqual(reportLines([]), ["No runs yet."]);
});

test("report: a million tokens and up shows as M, not k", () => {
  const big = past({ usage: { prompt: 1_233_500, completion: 1000 } });
  const lines = reportLines([big]);
  assert.match(lines[1], /done +5 +1\.2M/);
});

test("doctor --live: passes a model that answers, calls the tool and uses its result", async () => {
  const llm = (m: ReturnType<typeof scriptedModel>) => new Llm({ baseUrl: "http://fake/v1", model: "m", fetch: m.fetch, retries: 0 });
  const good = scriptedModel([{ text: "OK" }, { calls: [{ name: "read", args: { path: "note.txt" } }] }, { text: "It says kittiwake." }]);
  assert.deepEqual((await liveCheck(llm(good))).map((s) => s.ok), [true, true, true]);
  assert.equal(good.requests.length, 3);
  const noTools = scriptedModel([{ text: "OK" }, { text: "I cannot read files." }]);
  assert.deepEqual((await liveCheck(llm(noTools))).map((s) => [s.name, s.ok]), [["streams an answer", true], ["calls a tool", false]]);
  const down = scriptedModel([{ status: 401, body: "bad key" }]);
  assert.match((await liveCheck(llm(down)))[0].detail, /HTTP 401 bad key/);
  assert.equal(down.requests.length, 1);
});

test("doctor contacts only local servers and providers with a key", async () => {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (/_API_KEY$/.test(k)) delete process.env[k];
  const asked: string[] = [];
  try {
    const lines = await doctorLines({ keys: { groq: "k", nvidia: "bad" }, verified: { groq: { model: "q", at: "2026-12-07T00:00:00Z" } } }, async (url) => {
      asked.push(new URL(url).hostname);
      if (url.includes("nvidia")) throw new Error("HTTP 401");
      if (url.includes("127.0.0.1")) throw new Error("fetch failed");
      return ["a", "b"];
    });
    const line = (id: string) => lines.find((l) => l.startsWith(`${id} `));
    assert.deepEqual(asked.sort(), ["127.0.0.1", "127.0.0.1", "api.groq.com", "integrate.api.nvidia.com"]);
    assert.equal(line("groq"), "groq       ready, 2 models · verified live 2026-12-07 with q");
    assert.equal(line("nvidia"), "nvidia     key set, but HTTP 401 · not verified live");
    assert.equal(line("local"), "local      not running · not verified live");
    assert.equal(line("anthropic"), "anthropic  no key · not verified live");
  } finally {
    Object.assign(process.env, saved);
  }
});
