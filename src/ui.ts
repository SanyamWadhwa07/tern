// The terminal interface. Sea glass at night: deep sea-green and amber on whatever the terminal
// already shows. It paints text only, never backgrounds, so a transparent terminal stays transparent.
// While the model thinks or a command runs, a small tern flies over a strip of sea on the status line.
// Plain text when output is not a terminal or NO_COLOR is set. --record saves the session as an
// asciicast (v2) file, which the website and the README demo replay.
import { appendFileSync, writeFileSync } from "node:fs";
import type { RunEvent, RunResult } from "./agent.ts";

const rgb = (r: number, g: number, b: number) => (s: string) => `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m`;
const PAINT = {
  sea: rgb(94, 201, 160), // mint sea-green: marks, success
  deep: rgb(46, 138, 104), // deep green: frames, the sea
  amber: rgb(240, 180, 60), // the lighthouse: prompts, the tern, warnings
  coral: rgb(255, 107, 91), // errors
  dim: (s: string) => `\x1b[2m${s}\x1b[22m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
};
const PLAIN = { sea: String, deep: String, amber: String, coral: String, dim: String, bold: String } as unknown as typeof PAINT;

/** Wing beats, and the bird's place over the sea. */
export const WINGS = ["\\v/", "-v-", "/v\\", "-v-"];
export function flight(tick: number, width = 22): string {
  const at = tick % width;
  const sea = Array.from({ length: width }, (_, i) => ((i + tick) % 4 === 0 ? "~" : " ")).join("");
  return sea.slice(0, at) + WINGS[tick % WINGS.length] + sea.slice(at + 3);
}

export const BANNER = [
  "   __      _",
  "   \\ \\    / /   tern",
  "    \\ \\__/ /",
  "     \\_  _/ ",
  "       \\/",
];

const oneLine = (s: string, n = 90) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export class Ui {
  readonly c: typeof PAINT;
  private out: NodeJS.WriteStream;
  private tty: boolean;
  private timer?: NodeJS.Timeout;
  private tick = 0;
  private label = "";
  private started = 0;
  private statusShown = false;
  private streaming = false;
  private cast?: { file: string; t0: number };
  tokens = 0;

  constructor(out: NodeJS.WriteStream = process.stderr, opts: { color?: boolean; record?: string } = {}) {
    this.out = out;
    this.tty = Boolean(out.isTTY);
    this.c = (opts.color ?? (this.tty && !process.env.NO_COLOR)) ? PAINT : PLAIN;
    if (opts.record) {
      this.cast = { file: opts.record, t0: performance.now() };
      writeFileSync(opts.record, JSON.stringify({ version: 2, width: out.columns || 100, height: out.rows || 30, timestamp: Math.floor(Date.now() / 1000), title: "tern" }) + "\n");
    }
  }

  private raw(s: string) {
    this.out.write(s);
    if (this.cast) appendFileSync(this.cast.file, JSON.stringify([+((performance.now() - this.cast.t0) / 1000).toFixed(3), "o", s]) + "\n");
  }

  private clearStatus() {
    if (this.statusShown) this.raw("\r\x1b[2K");
    this.statusShown = false;
  }

  private drawStatus() {
    if (!this.tty || !this.label || this.streaming) return;
    const secs = ((performance.now() - this.started) / 1000).toFixed(1);
    const k = this.tokens ? ` · ${(this.tokens / 1000).toFixed(1)}k tokens` : "";
    this.raw(`\r\x1b[2K${this.c.amber(flight(this.tick))} ${this.c.dim(`${this.label} ${secs}s${k}`)}`);
    this.statusShown = true;
  }

  /** Shows the flying tern with a label until the next line is printed or idle() is called. */
  busy(label: string) {
    this.label = label;
    this.started = performance.now();
    this.streaming = false;
    if (!this.tty) return;
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      this.tick++;
      this.drawStatus();
    }, 120);
    this.drawStatus();
  }

  idle() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.label = "";
    this.clearStatus();
  }

  line(s = "") {
    this.clearStatus();
    this.raw(`${s}\n`);
    this.drawStatus();
  }

  /** Model text as it streams in. */
  text(delta: string) {
    if (!this.streaming) {
      this.clearStatus();
      this.streaming = true;
    }
    this.raw(delta);
  }

  banner(info: { version: string; model: string; provider: string; memory: boolean; cwd: string }) {
    const { c } = this;
    const rows = [
      `${c.amber(BANNER[0])}`,
      `${c.amber(BANNER[1].slice(0, 15))} ${c.bold(c.sea("tern"))} ${c.dim(info.version)}`,
      `${c.amber(BANNER[2])}     ${c.dim("model")}   ${info.model} ${c.dim(`on ${info.provider}`)}`,
      `${c.amber(BANNER[3])}      ${c.dim("memory")}  ${info.memory ? c.sea("Sapwood") : c.dim("off")}`,
      `${c.amber(BANNER[4])}        ${c.dim("in")}      ${info.cwd}`,
    ];
    this.line();
    for (const r of rows) this.line(`  ${r}`);
    this.line(c.deep(`  ${"~ ".repeat(26)}`));
    this.line();
  }

  event(e: RunEvent) {
    const { c } = this;
    switch (e.type) {
      case "memory":
        this.line(c.dim(`  ◆ memory: about ${Math.ceil(e.text.length / 4)} tokens from Sapwood`));
        break;
      case "reply":
        if (this.streaming) {
          this.streaming = false;
          this.raw("\n");
        }
        this.tokens += e.usage.prompt + e.usage.completion;
        if (e.repairs.length) this.line(c.dim(`  ↺ repaired: ${e.repairs.join(", ")}`));
        for (const b of e.bad) this.line(c.coral(`  ✗ ${b.name}: ${oneLine(b.error)}`));
        break;
      case "call":
        this.line(`${c.sea("●")} ${c.bold(e.name)} ${c.dim(oneLine(summarize(e.name, e.args), 100))}`);
        this.busy(e.name === "bash" ? "running" : e.name);
        break;
      case "tool":
        this.idle();
        for (const l of resultLines(e.name, e.result, c)) this.line(l);
        break;
      case "claim": {
        this.idle();
        const cl = e.claim;
        if (cl.accepted) this.line(c.sea(`✔ done`) + c.dim(cl.checks.length ? ` · ${cl.checks.length} of ${cl.checks.length} checks passed` : cl.evidence ? " · checked by the agent" : " · no checks"));
        else this.line(c.amber(`✘ not done yet`) + c.dim(` · ${cl.tampered.length ? "protected files restored" : cl.checks.some((k) => k.exit !== 0) ? "a check failed" : "nothing was run since the last edit"}`));
        break;
      }
      case "guard":
        for (const n of e.notes) this.line(c.amber(`  ! ${oneLine(n.split("\n")[0], 110)}`));
        if (e.stop) this.line(c.coral(`  ■ stopped: ${e.stop.replace("_", " ")}`));
        break;
    }
  }

  summary(r: RunResult, ms: number, logDir: string) {
    const { c } = this;
    this.idle();
    const ok = r.status === "done";
    const cost = r.usage.cost !== undefined ? ` · $${r.usage.cost.toFixed(4)}` : "";
    const head = ok ? c.sea("done") : c.amber(r.status.replace("_", " "));
    this.line();
    this.line(c.deep("  ╭─") + ` ${head} ${c.dim(`in ${r.turns} turns · ${(ms / 1000).toFixed(0)}s · ${(r.usage.prompt + r.usage.completion).toLocaleString("en")} tokens${cost}`)}`);
    if (r.repairs) this.line(c.deep("  │ ") + c.dim(`${r.repairs} tool-call fixes`));
    if (r.error) this.line(c.deep("  │ ") + c.coral(oneLine(r.error, 110)));
    this.line(c.deep("  ╰─ ") + c.dim(`log: ${logDir}`));
  }
}

function summarize(name: string, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>;
  if (name === "bash") return String(a.command ?? "");
  if (name === "read") return String(a.path ?? "") + (a.offset ? `:${a.offset}` : "");
  if (name === "edit") return `${a.path} ${a.start ? `at ${a.start}` : a.after !== undefined ? `after ${a.after}` : "(whole file)"}`;
  return "";
}

/** A short view of a tool result: what happened, then the lines that matter. */
export function resultLines(name: string, result: string, c: typeof PAINT): string[] {
  const lines = result.split("\n");
  const pipe = c.deep("  └ ");
  if (result.startsWith("error:")) return [pipe + c.coral(oneLine(result.slice(7), 110))];
  if (name === "bash") {
    const [head, ...rest] = lines;
    const failed = !/^exit 0$/.test(head);
    const body = rest.filter((l) => l.trim() && l !== "(no output)");
    const tail = body.slice(-3).map((l) => c.deep("    ") + (failed ? c.coral(oneLine(l, 100)) : c.dim(oneLine(l, 100))));
    return [pipe + (failed ? c.coral(head) : c.sea(head)) + c.dim(body.length ? ` · ${body.length} lines` : ""), ...tail];
  }
  if (name === "edit") {
    const changed = lines.slice(1, 6).map((l) => c.deep("    ") + c.sea("+ ") + c.dim(oneLine(l.replace(/^\d+:[0-9a-f]{2}\|/, ""), 100)));
    return [pipe + c.sea(oneLine(lines[0], 100)), ...changed];
  }
  if (name === "read") return [pipe + c.dim(`${lines.filter((l) => /^\d+:[0-9a-f]{2}\|/.test(l)).length || lines.length} lines`)];
  return [pipe + c.dim(oneLine(result, 100))];
}
