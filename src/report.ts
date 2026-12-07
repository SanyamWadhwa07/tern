// `tern report`: what past runs cost and how they ended, read from the result.json each one leaves.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunResult } from "./agent.ts";
import { configPath } from "./providers.ts";
import type { RunMeta } from "./runlog.ts";

/** A result.json, as far as the report reads it. Runs from before 0.2 have no metrics. */
export type PastRun = Pick<RunMeta, "model" | "cwd" | "startedAt" | "task"> & Pick<RunResult, "status" | "turns" | "usage"> & { metrics?: RunResult["metrics"]; outcome?: "kept" | "rolled_back" | "no_edits" };

export const runsHome = () => join(dirname(configPath()), "runs");

export function pastRuns(home = runsHome()): PastRun[] {
  if (!existsSync(home)) return [];
  const out: PastRun[] = [];
  for (const id of readdirSync(home).sort().reverse()) {
    try {
      out.push(JSON.parse(readFileSync(join(home, id, "result.json"), "utf8")));
    } catch {} // still running, or killed before it wrote a result
  }
  return out;
}

const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);
const rejected = (r: PastRun) => sum(Object.values(r.metrics?.edits.rejected ?? {}));
const edits = (r: PastRun) => (r.metrics?.edits.applied ?? 0) + rejected(r);
const tokens = (r: PastRun) => r.usage.prompt + r.usage.completion;
const k = (n: number) => (n < 1000 ? String(n) : n < 1_000_000 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1_000_000).toFixed(1)}M`);
const time = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`);
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function table(rows: string[][]): string[] {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd());
}

/** The newest runs, one per line, then totals for each model over every run on disk. */
export function reportLines(runs: PastRun[], show = 10): string[] {
  if (!runs.length) return ["No runs yet."];
  const rows = runs.slice(0, show).map((r) => [
    new Date(r.startedAt).toLocaleString("sv").slice(5, 16),
    r.status.replace("_", " ") + (r.outcome === "rolled_back" ? ", undone" : ""),
    String(r.turns),
    k(tokens(r)),
    r.metrics ? time(r.metrics.ms) : "-",
    r.metrics ? `${r.metrics.edits.applied}/${edits(r)}` : "-",
    cut(r.model, 28),
    cut((r.task ?? "").replace(/\s+/g, " ").trim(), 44),
  ]);
  const byModel = Object.entries(Object.groupBy(runs, (r) => r.model)).map(([model, list]) => {
    const all = list!;
    const timed = all.filter((r) => r.metrics);
    const tried = sum(all.map(edits));
    const cost = all.filter((r) => r.usage.cost !== undefined);
    return [
      cut(model, 40),
      String(all.length),
      String(all.filter((r) => r.status === "done").length),
      k(Math.round(sum(all.map(tokens)) / all.length)),
      timed.length ? time(sum(timed.map((r) => r.metrics!.ms)) / timed.length) : "-",
      tried ? `${sum(all.map(rejected))} of ${tried}` : "-",
      cost.length ? `$${sum(cost.map((r) => r.usage.cost!)).toFixed(4)}` : "-",
    ];
  });
  return [
    ...table([["when", "ended", "turns", "tokens", "time", "edits ok", "model", "task"], ...rows]),
    "",
    ...table([["model", "runs", "done", "tokens/run", "time/run", "edits rejected", "cost"], ...byModel]),
    "",
    '"done" means the agent\'s claim was accepted, not that the work was graded. Cost is shown where the provider reports it.',
  ];
}
