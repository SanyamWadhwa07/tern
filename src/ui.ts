// The terminal interface. Sea glass at night: deep sea-green and amber on whatever the terminal
// already shows. It paints text only, never backgrounds, so a transparent terminal stays transparent.
// While the model thinks or a command runs, a small tern flies over a strip of sea on the status line.
// Plain text when output is not a terminal or NO_COLOR is set. --record saves the session as an
// asciicast (v2) file, which the website and the README demo replay.
import { appendFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import type { RunEvent, RunResult } from "./agent.ts";
import { diffFile } from "./diff.ts";
import type { Rollback, Snapshot } from "./snapshot.ts";

// 24-bit colour where the terminal says it has it (or is Windows Terminal), else the nearest of the
// 256 standard colours, which every modern terminal supports.
export const truecolor = /truecolor|24bit/i.test(process.env.COLORTERM ?? "") || Boolean(process.env.WT_SESSION) || process.env.TERM_PROGRAM === "vscode";
const rgb = (r: number, g: number, b: number, c256: number) => (s: string) =>
  truecolor ? `\x1b[38;2;${r};${g};${b}m${s}\x1b[39m` : `\x1b[38;5;${c256}m${s}\x1b[39m`;
const PAINT = {
  sea: rgb(94, 201, 160, 79), // mint sea-green: marks, success
  deep: rgb(46, 138, 104, 29), // deep green: frames, the sea
  amber: rgb(240, 180, 60, 214), // the lighthouse: prompts, the tern, warnings
  coral: rgb(255, 107, 91, 203), // errors
  dim: (s: string) => `\x1b[2m${s}\x1b[22m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
};
export type Palette = typeof PAINT;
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
  hint = ""; // e.g. "esc to interrupt", shown on the status line

  constructor(out: NodeJS.WriteStream = process.stderr, opts: { color?: boolean; record?: string } = {}) {
    this.out = out;
    this.tty = Boolean(out.isTTY) || process.env.TERN_FORCE_TTY === "1"; // for recording demos through a pipe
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
    const k = (this.tokens ? ` · ${(this.tokens / 1000).toFixed(1)}k tokens` : "") + (this.hint ? ` · ${this.hint}` : "");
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

  private pending = "";
  private hiding = false;

  /**
   * Model text as it streams in. A reply that is really a tool call written as text (Qwen XML,
   * <tool_call> JSON) is held back: the repaired call is shown instead.
   */
  text(delta: string) {
    if (this.hiding) return;
    if (!this.streaming) {
      this.pending += delta;
      const head = this.pending.trimStart();
      if (head.length < 12 && !head.includes("\n")) return; // not enough to tell yet
      if (/^(<tool_call|<function=|<invoke|\{\s*"(name|tool)"|\[\s*\{)/.test(head)) {
        this.hiding = true;
        return;
      }
      this.clearStatus();
      this.streaming = true;
      delta = this.pending;
    }
    this.raw(delta);
  }

  private endReply() {
    if (this.streaming) this.raw("\n");
    else if (this.pending.trim() && !this.hiding) {
      this.clearStatus();
      this.raw(`${this.pending}\n`); // a short reply that never reached the 12 characters needed to judge it
    }
    this.streaming = false;
    this.hiding = false;
    this.pending = "";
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
        this.endReply();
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
    this.line(c.deep("  ╰─ ") + c.dim(`log: ${shortPath(logDir)}`));
  }
}

/** The run's edits as one diff, then the files shell commands changed. */
export function reviewLines(s: Snapshot, c: typeof PAINT = PLAIN, maxLines = 60): string[] {
  const out: string[] = [];
  for (const d of s.changes().map(diffFile)) {
    out.push(`  ${c.bold(d.path)} ${c.dim(`${d.what === "changed" ? "" : `${d.what} `}(+${d.added} −${d.removed})`)}`);
    for (const l of d.lines.slice(0, maxLines)) {
      const text = `    ${l.kind === "@" ? "" : `${l.kind} `}${l.text}`;
      out.push(l.kind === "+" ? c.sea(text) : l.kind === "-" ? c.coral(text) : c.dim(text));
    }
    if (d.lines.length > maxLines) out.push(c.dim(`    (${d.lines.length - maxLines} more lines)`));
  }
  const shell = s.shell.filter((p) => !s.paths.includes(p));
  if (shell.length) out.push(c.amber(`  changed by shell commands, not undone by a rollback: ${shell.slice(0, 10).join(", ")}${shell.length > 10 ? ` and ${shell.length - 10} more` : ""}`));
  return out;
}

export function rollbackLines(r: Rollback, c: typeof PAINT = PLAIN): string[] {
  const n = r.restored.length;
  return [
    c.sea(`  Rolled back ${n} file${n === 1 ? "" : "s"}${n ? `: ${r.restored.join(", ")}` : "."}`),
    ...r.skipped.map((s) => c.amber(`  left alone: ${s.path} (${s.why})${s.original ? `. Original: ${s.original}` : ""}`)),
  ];
}

/** A path as a person would type it: relative to the current folder, else to home as "~". */
export function shortPath(p: string, cwd = process.cwd(), home = homedir()): string {
  const rel = relative(cwd, p);
  if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel;
  const fromHome = relative(home, p);
  return fromHome && !fromHome.startsWith("..") && !isAbsolute(fromHome) ? join("~", fromHome) : p;
}

export function summarize(name: string, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>;
  if (name === "bash") return String(a.command ?? "");
  if (name === "read") return String(a.path || ".") + (Number(a.offset) > 1 ? `:${a.offset}` : "");
  if (name === "edit") return `${a.path}${a.old ? "" : a.start ? ` at ${a.start}` : a.after !== undefined ? ` after ${a.after}` : " (whole file)"}`;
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
    return [pipe + (failed ? c.coral(head) : c.sea(head)) + c.dim(body.length ? ` · ${body.length} line${body.length === 1 ? "" : "s"}` : ""), ...tail];
  }
  if (name === "edit") {
    // Only the lines the edit wrote get a "+"; the two lines of context around them stay plain.
    const range = /lines (\d+)-(\d+)/.exec(lines[0]);
    const [from, to] = range ? [+range[1], +range[2]] : [0, -1];
    const cut = lines.lastIndexOf("replaced:");
    // Anchored lines carry their number; plain ones start two lines above the edit.
    const shown = lines
      .slice(1, cut < 0 ? undefined : cut)
      .map((l, i) => {
        const tag = /^(\d+):[0-9a-f]{2}\|/.exec(l);
        return tag ? { n: +tag[1], text: l.slice(tag[0].length) } : { n: Math.max(1, from - 2) + i, text: l };
      })
      .slice(0, 10);
    const removed = cut < 0 ? [] : lines.slice(cut + 1).filter((l) => l.startsWith("-")).map((l) => l.slice(1));
    const added = Math.max(0, to - from + 1);
    const width = Math.max(40, (process.stderr.columns || 110) - 14);
    const code = (s: string) => {
      const t = s.replace(/\t/g, "  ").trimEnd();
      return t.length > width ? `${t.slice(0, width - 1)}…` : t; // keep indentation: it is code
    };
    const num = (n: number | string) => c.dim(String(n).padStart(4));
    const body: string[] = [];
    for (const l of shown) {
      const { n, text } = l;
      if (n === from) for (const r of removed) body.push(`  ${num("")} ${c.coral(`- ${code(r)}`)}`); // old lines, where the new ones start
      body.push(`  ${num(n)} ${n >= from && n <= to ? c.sea(`+ ${code(text)}`) : c.dim(`  ${code(text)}`)}`);
    }
    const file = /^edited (.+?), /.exec(lines[0])?.[1] ?? "";
    return [pipe + c.sea(`edited ${file}`) + c.dim(` (+${added} −${removed.length})`), ...body];
  }
  if (name === "read") {
    const n = lines.filter((l) => /^\d+:[0-9a-f]{2}\|/.test(l)).length || lines.length;
    return [pipe + c.dim(`${n} line${n === 1 ? "" : "s"}`)];
  }
  return [pipe + c.dim(oneLine(result, 100))];
}
