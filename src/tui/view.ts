// What the control center shows, as a pure function: state in, one string per row out.
//
// Every session has a flight path, one mark per action: · read, + edit, $ command, x failed, with the
// tern at its head while it runs. The log uses the same marks, so the path is the log in short.
import type { RunEvent } from "../agent.ts";
import { resultLines, summarize, WINGS } from "../ui.ts";
import { fit, spread, width, wrap } from "./screen.ts";
import type { Theme } from "./themes.ts";

export type SessionState = "queued" | "running" | "paused" | "needs you" | "done" | "failed";
export type SessionView = {
  id: string;
  parent?: string; // the lead session, for a subagent
  title: string;
  state: SessionState;
  model: string;
  branch: string;
  seconds: number;
  tokens: number;
  doing?: string; // "thinking", or the command that runs now
  added: number;
  removed: number;
  events: RunEvent[];
};
export type View = { sessions: SessionView[]; selected: string; limits: string[]; input: string; tick: number };

const MARKS: Record<string, string> = { read: "·", edit: "+", bash: "$" };
const failed = (result: string) => /^(?:error:|exit (?!0\b)|timed out)/.test(result);

function path(s: SessionView, cells: number, tick: number, t: Theme): string {
  const { c } = t;
  const marks: string[] = [];
  for (const e of s.events) {
    if (e.type === "tool") marks.push(failed(e.result) ? c.coral("x") : e.name === "edit" ? c.sea("+") : c.dim(MARKS[e.name] ?? "·"));
    if (e.type === "reply") for (const _ of e.bad) marks.push(c.coral("x"));
  }
  const head = s.state === "running" ? ` ${c.amber(WINGS[tick % WINGS.length])}` : "";
  const room = cells - width(head);
  const shown = marks.slice(-room).join("") + head;
  if (s.state !== "running") return shown;
  const left = Math.max(0, cells - width(shown) - 1); // open water ahead of the bird
  return `${shown} ${c.deep(Array.from({ length: left }, (_, i) => ((i + tick) % 4 === 0 ? "~" : " ")).join(""))}`;
}

function status(s: SessionView, t: Theme): string {
  const { c } = t;
  if (s.state === "needs you") return c.amber(c.bold("needs you"));
  if (s.state === "running") return c.sea(clock(s.seconds));
  if (s.state === "failed") return c.coral("failed");
  return c.dim(s.state);
}

const clock = (s: number) => (s < 60 ? `${Math.floor(s)}s` : `${Math.floor(s / 60)}m ${String(Math.floor(s % 60)).padStart(2, "0")}s`);
const changes = (s: SessionView, t: Theme) => (s.added || s.removed ? `${t.c.sea(`+${s.added}`)} ${t.c.coral(`−${s.removed}`)}` : "");

function list(v: View, cells: number, t: Theme): string[] {
  const rows: string[] = [];
  const add = (s: SessionView, row: string) => {
    const on = s.id === v.selected;
    const full = `${on ? t.c.amber("▌") : " "}${fit(row, cells - 2)} `;
    rows.push(on ? t.picked(full) : full);
  };
  for (const s of v.sessions.filter((x) => !x.parent)) {
    const inner = cells - 2;
    add(s, spread(s.id === v.selected ? t.c.bold(s.title) : s.title, ` ${status(s, t)}`, inner));
    if (s.state !== "queued") {
      const diff = changes(s, t);
      add(s, spread(path(s, inner - (diff ? width(diff) + 2 : 0), v.tick, t), diff, inner));
    }
    const children = v.sessions.filter((x) => x.parent === s.id);
    children.forEach((k, i) => add(k, spread(`${t.c.deep(i === children.length - 1 ? " ╰─ " : " ├─ ")}${k.title}`, ` ${status(k, t)}`, inner)));
    rows.push(" ".repeat(cells));
  }
  return rows;
}

/** A session's log: what the model said, what it did, and how that went. */
export function logLines(events: RunEvent[], cells: number, t: Theme): string[] {
  const { c } = t;
  const out: string[] = [];
  for (const e of events) {
    if (e.type === "reply") {
      const text = e.raw.calls.length || !e.calls.length ? e.raw.text.trim() : ""; // a call written as text is shown as a call
      if (text) out.push("", ...wrap(text, cells), "");
      for (const b of e.bad) out.push(`${c.coral("x")} ${b.name} ${c.coral(b.error)}`);
    } else if (e.type === "tool") {
      const mark = failed(e.result) ? c.coral("x") : e.name === "edit" ? c.sea("+") : c.amber(MARKS[e.name] ?? "·");
      const shown = resultLines(e.name, e.result, c).map((l) => l.replace("  └ ", "  "));
      const ok = !failed(e.result);
      const beside = ok && e.name === "read" ? shown.shift() : ""; // "38 lines" fits on the same row
      if (ok && e.name === "edit") shown.shift(); // it only repeats the file name
      out.push(`${mark} ${summarize(e.name, e.args)}${beside}`, ...shown);
    } else if (e.type === "claim") {
      out.push("", e.claim.accepted ? c.sea(`done, ${e.claim.checks.length ? "every check passed" : "no checks to run"}`) : c.amber("not done yet, a check failed"));
    } else if (e.type === "guard") {
      for (const n of e.notes) out.push(c.amber(`! ${n.split("\n")[0]}`));
    }
  }
  return out.filter((l, i) => l !== "" || (i > 0 && out[i - 1] !== ""));
}

export function view(v: View, cols: number, rows: number, t: Theme): string[] {
  const { c } = t;
  const s = v.sessions.find((x) => x.id === v.selected);
  const side = cols >= 90 ? Math.min(44, Math.floor(cols * 0.36)) : 0; // a narrow window shows only the open session
  const main = cols - side - (side ? 3 : 2);
  const body = rows - 5;

  const right: string[] = [];
  if (s) {
    right.push(spread(c.bold(s.title), `  ${c.dim(s.model)}`, main));
    right.push(spread(c.dim(`${s.branch}  ${clock(s.seconds)}  ${s.tokens.toLocaleString("en")} tokens`), changes(s, t), main), "");
    const now = s.state === "running" ? ["", `${c.amber(WINGS[v.tick % WINGS.length])} ${c.dim(s.doing ?? "thinking")}`] : s.state === "needs you" ? ["", `${c.amber(c.bold("Keep these changes?"))}  ${c.bold("a")} accept  ${c.bold("r")} roll back  ${c.bold("d")} full diff`] : [];
    const room = body - right.length - now.length;
    right.push(...logLines(s.events, main, t).slice(-room), ...now);
  } else right.push("", c.dim("No sessions yet. Describe a task below and press Enter."));

  const left = side ? list(v, side, t) : [];
  const rule = (joint: string) => c.deep(side ? "─".repeat(side) + joint + "─".repeat(cols - side - 1) : "─".repeat(cols));
  const keys = [["↑↓", "switch"], ["n", "new"], ["p", "pause"], ["x", "cancel"], ["d", "diff"], ["q", "quit"]].map(([k, what]) => `${c.bold(k)} ${c.dim(what)}`).join("   ");
  return [
    spread(` ${c.amber("\\v/")} ${c.bold("tern")}`, `${c.dim(v.limits.join("    "))} `, cols),
    rule("┬"),
    ...Array.from({ length: body }, (_, i) => (side ? fit(left[i] ?? "", side) + c.deep("│") + " " : " ") + fit(right[i] ?? "", main) + " "),
    rule("┴"),
    fit(` ${c.amber("›")} ${v.input ? `${v.input}${c.amber("▏")}` : c.dim("describe a task to start a session")}`, cols),
    fit(` ${keys}`, cols),
  ];
}
