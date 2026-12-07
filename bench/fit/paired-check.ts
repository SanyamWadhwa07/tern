// Day-1 check for the fitting idea: does the way a model is asked to edit a file change how often it
// gets the edit right? Each item is a real source file with one small planted bug. The model sees the
// file and the bug, and must fix it with one edit call. The same items run under all three edit
// strategies (paired), and an edit counts only if the file comes back byte-for-byte as the original.
//
//   node --experimental-strip-types bench/fit/paired-check.ts [--items 20] [--provider ID | --base-url URL] [--model ID] [--out FILE]
//   node --experimental-strip-types bench/fit/paired-check.ts --summary [--out FILE]
//
// Items come from a pinned commit of this repo's own source (the development pool), chosen with a
// fixed seed. Finished (item, strategy) pairs are skipped, so an interrupted run resumes. A request that
// fails (a rate limit, a stalled server) says nothing about the model: the run stops and nothing is scored.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { splitLines } from "../../src/anchors.ts";
import { STRATEGIES, type EditStrategy } from "../../src/edit/strategy.ts";
import { Llm } from "../../src/llm.ts";
import { editSpec, editTool } from "../../src/prompt.ts";
import { findProvider, keyFor, loadConfig } from "../../src/providers.ts";
import { repairCalls } from "../../src/repair.ts";

const POOL_COMMIT = "33f2d61";
const POOL = ["context", "prompt", "memory", "providers", "runlog", "tools", "shell", "budget", "anchors", "gate", "llm", "agent"].map((f) => `src/${f}.ts`);
const SWAPS: [string, string][] = [[" === ", " !== "], [" !== ", " === "], [" < ", " <= "], [" > ", " >= "], [" + 1", " - 1"], [" - 1", " + 1"], [" && ", " || "], [" || ", " && "], ["true", "false"], ["false", "true"]];
const SEED = 20261207;

export type Item = { id: string; file: string; line: number; original: string; mutated: string; wrong: string; right: string; shownLine: string };

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One planted bug per item: a token on one line is swapped, on a line whose new text is unique in the file. */
export function makeItems(count: number, read: (file: string) => string): Item[] {
  const rand = rng(SEED);
  const items: Item[] = [];
  const used = new Set<string>();
  for (let n = 0; items.length < count && n < count * 20; n++) {
    const file = POOL[n % POOL.length];
    const original = read(file);
    const lines = splitLines(original).lines;
    const options: { line: number; from: string; to: string }[] = [];
    lines.forEach((text, i) => {
      const t = text.trim();
      if (t.startsWith("//") || t.startsWith("*") || t.length > 140) return;
      for (const [from, to] of SWAPS) if (text.split(from).length === 2) options.push({ line: i + 1, from, to });
    });
    const pick = options[Math.floor(rand() * options.length)];
    if (!pick || used.has(`${file}:${pick.line}`)) continue;
    const changed = [...lines];
    changed[pick.line - 1] = changed[pick.line - 1].replace(pick.from, pick.to);
    const shownLine = changed[pick.line - 1].trim();
    if (changed.filter((l) => l.trim() === shownLine).length !== 1) continue;
    used.add(`${file}:${pick.line}`);
    items.push({ id: `${file.slice(4, -3)}:${pick.line}`, file, line: pick.line, original, mutated: changed.join("\n") + "\n", wrong: pick.to.trim(), right: pick.from.trim(), shownLine });
  }
  return items;
}

export function messagesFor(item: Item, s: EditStrategy) {
  const lines = splitLines(item.mutated).lines;
  return [
    { role: "system" as const, content: `You fix one bug in one file by calling the edit tool exactly once.\n- edit: ${s.prompt.edit}` },
    {
      role: "user" as const,
      content: `File ${item.file}:\n\n${s.view(lines, 1, lines.length)}\n\nBug: this line is wrong:\n    ${item.shownLine}\n\`${item.wrong}\` should be \`${item.right}\`. Fix it with one edit call. Change nothing else.`,
    },
  ];
}

/** Applies the model's reply to the buggy file and compares with the original. */
export function score(item: Item, s: EditStrategy, reply: { text: string; calls: { id?: string; name: string; arguments: string }[] }) {
  const r = repairCalls(reply.calls, reply.text, editSpec(s));
  const call = r.calls.find((c) => c.name === "edit");
  if (!call) return { called: false, applied: false, correct: false, kind: r.bad.length ? "bad_call" : "no_call", repairs: r.repairs };
  const out = s.apply(item.mutated, call.args);
  const wholeFile = s.id === "anchor" && call.args.start === undefined && call.args.after === undefined;
  return { called: true, applied: out.ok, correct: out.ok && out.text === item.original, kind: out.ok ? (out.text === item.original ? "ok" : "wrong_result") : out.kind, repairs: r.repairs, wholeFile };
}

type Row = { item: string; strategy: string; lines: number; called: boolean; applied: boolean; correct: boolean; kind: string; prompt: number; completion: number; ms: number; finish?: string };

function wilson(k: number, n: number, z = 1.96) {
  if (!n) return [0, 0];
  const p = k / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [(c - m) / d, (c + m) / d].map((x) => Math.round(100 * x));
}
/** Two-sided exact test on the pairs where exactly one strategy was right. */
function mcnemar(a: number, b: number) {
  const n = a + b;
  let p = 0, c = 1;
  for (let i = 0; i <= Math.min(a, b); i++) (p += c), (c = (c * (n - i)) / (i + 1));
  return Math.min(1, (2 * p) / 2 ** n);
}

function summary(file: string) {
  const rows: Row[] = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const ids = Object.keys(STRATEGIES);
  console.log("strategy   correct        95% CI      applied  mean out tokens  out tokens per correct edit");
  for (const id of ids) {
    const r = rows.filter((x) => x.strategy === id);
    const k = r.filter((x) => x.correct).length, out = r.reduce((s, x) => s + x.completion, 0);
    const [lo, hi] = wilson(k, r.length);
    console.log(id.padEnd(10), `${k}/${r.length}`.padEnd(8), `${r.length ? Math.round((100 * k) / r.length) : 0}%`.padEnd(5), `${lo}-${hi}%`.padEnd(11), String(r.filter((x) => x.applied).length).padEnd(8), String(r.length ? Math.round(out / r.length) : 0).padEnd(16), k ? Math.round(out / k) : "-");
    const kinds: Record<string, number> = {};
    for (const x of r) if (!x.correct) kinds[x.kind] = (kinds[x.kind] ?? 0) + 1;
    if (Object.keys(kinds).length) console.log("           failures:", JSON.stringify(kinds));
  }
  const right = (id: string) => new Map(rows.filter((x) => x.strategy === id).map((x) => [x.item, x.correct]));
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++) {
      const A = right(ids[i]), B = right(ids[j]);
      let a = 0, b = 0, both = 0;
      for (const [item, ok] of A) if (B.has(item)) ok && !B.get(item) ? a++ : !ok && B.get(item) ? b++ : both++;
      console.log(`${ids[i]} vs ${ids[j]}: only ${ids[i]} right ${a}, only ${ids[j]} right ${b}, same ${both}, exact p = ${mcnemar(a, b).toFixed(3)}`);
    }
}

if (import.meta.main ?? process.argv[1]?.endsWith("paired-check.ts")) {
  const { values: v } = parseArgs({ options: { items: { type: "string" }, provider: { type: "string" }, "base-url": { type: "string" }, model: { type: "string" }, out: { type: "string" }, summary: { type: "boolean" } } });
  const out = v.out ?? "bench/fit/results/day1-qwen3.5-9b-q4km.jsonl";
  if (v.summary) {
    summary(out);
    process.exit(0);
  }
  const provider = findProvider(v.provider ?? "local")!;
  const baseUrl = v["base-url"] ?? provider.baseUrl;
  const apiKey = keyFor(provider, loadConfig());
  const thinking = v.provider ? 3000 : 0; // hosted models think before they call; the local run capped that at the server
  const model = v.model ?? "qwen3.5-9b";
  const items = makeItems(Number(v.items ?? 20), (f) => execFileSync("git", ["show", `${POOL_COMMIT}:${f}`], { encoding: "utf8" }));
  mkdirSync(dirname(out), { recursive: true });
  const done = new Set(existsSync(out) ? readFileSync(out, "utf8").trim().split("\n").filter(Boolean).map((l) => `${JSON.parse(l).item}|${JSON.parse(l).strategy}`) : []);
  const order = Object.values(STRATEGIES);
  for (const [i, item] of items.entries()) {
    const lines = splitLines(item.mutated).lines.length;
    for (let k = 0; k < order.length; k++) {
      const s = order[(i + k) % order.length]; // rotate the order so no strategy always runs first
      if (done.has(`${item.id}|${s.id}`)) continue;
      const maxTokens = thinking + (s.id === "whole" ? Math.ceil(item.mutated.length / 2.5) + 400 : 900);
      const llm = new Llm({ baseUrl, model, apiKey, api: provider.api, temperature: 0.2, maxTokens, idleMs: v.provider ? 180_000 : 900_000, retries: v.provider ? 4 : 1 });
      const t0 = Date.now();
      let row: Row;
      try {
        const reply = await llm.chat(messagesFor(item, s), [editTool(s)]);
        const r = score(item, s, reply);
        row = { item: item.id, strategy: s.id, lines, called: r.called, applied: r.applied, correct: r.correct, kind: r.kind, prompt: reply.usage.prompt, completion: reply.usage.completion, ms: Date.now() - t0, finish: reply.finish };
      } catch (e) {
        console.error(`Stopped at ${item.id} ${s.id}: ${(e as Error).message.slice(0, 300)}\nRun the same command again to go on.`);
        process.exit(1);
      }
      appendFileSync(out, JSON.stringify(row) + "\n");
      console.log(`${String(i + 1).padStart(2)}/${items.length} ${item.id.padEnd(14)} ${s.id.padEnd(8)} ${row.correct ? "correct" : row.kind.padEnd(12)} ${row.completion} tokens ${Math.round(row.ms / 1000)} s`);
    }
  }
  summary(out);
}
