// What the control center shows, as a pure function: state in, one string per row out.
//
// Every session has a flight path, one mark per action: · read, + edit, $ command, x failed, with the
// tern at its head while it runs. The log uses the same marks, so the path is the log in short.
import type { RunEvent } from "../agent.ts";
import type { SessionState } from "../orchestrator/sessions.ts";
import { resultLines, summarize, WINGS } from "../ui.ts";
import { fit, spread, width, wrap } from "./screen.ts";
import type { Theme } from "./themes.ts";

export type SessionView = {
  id: string;
  parent?: string; // the lead session, for a subagent
  title: string;
  state: SessionState;
  model: string;
  branch?: string; // gone once the work is accepted
  seconds: number;
  tokens: number;
  doing?: string; // "thinking", or the command that runs now
  note?: string; // why it stopped, or what to know
  ask?: { command: string; why: string }; // a risky command that waits for an answer
  added: number;
  removed: number;
  events: RunEvent[];
};
export type View = {
  sessions: SessionView[];
  selected: string;
  limits: string[];
  input?: { label: string; text: string }; // the prompt, while typing
  message?: string; // shown in the prompt's place
  diff?: string[]; // shown instead of the log
  scroll: number; // rows up from the end of the log, or down from the start of a diff
  tick: number;
};

const MARKS: Record<string, string> = { read: "·", edit: "+", bash: "$" };
export const failed = (result: string) => /^(?:error:|exit (?!0\b)|timed out)/.test(result);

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

/** The sessions, scrolled down just enough to show the open one. */
function list(v: View, cells: number, height: number, t: Theme): string[] {
  const rows: string[] = [];
  let at = 0;
  const add = (s: SessionView, row: string) => {
    const on = s.id === v.selected;
    const full = `${on ? t.c.amber("▌") : " "}${fit(row, cells - 2)} `;
    rows.push(on ? t.picked(full) : full);
    if (on) at = rows.length - 1;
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
  return rows.slice(Math.max(0, at - height + 1));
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
      for (const n of e.notes) if (!n.startsWith("Context:")) out.push(c.amber(`! ${n.split("\n")[0]}`)); // trimming is routine
    }
  }
  return out.filter((l, i) => l !== "" || (i > 0 && out[i - 1] !== ""));
}

/** The keys that do something for this session, in the order shown. */
export function keysFor(s: SessionView | undefined): [key: string, what: string][] {
  const open: [string, string][] = [["↑↓", "switch"], ["n", "new"]];
  if (s?.ask) open.push(["y", "run it"], ["x", "do not run it"]);
  else if (s) {
    const going = s.state === "running" || s.state === "queued";
    if (going) open.push(["p", "pause"]);
    else if (s.branch) {
      if (s.added || s.removed) open.push(["a", "accept"]);
      if (s.state === "paused" || s.state === "failed") open.push(["p", "continue"]);
      open.push(["r", "reply"]);
    } else if (s.state === "paused" || s.state === "failed") open.push(["p", "start"]);
    if (s.branch) open.push(["d", "diff"]);
    open.push(["x", s.branch || going ? "discard" : "remove"]);
  }
  return [...open, ["c", "colours"], ["q", "quit"]];
}

const diffColour = (l: string, t: Theme) => (/^(?:diff|index|---|\+\+\+|new file|deleted file|similarity|rename)/.test(l) ? t.c.dim(l) : l.startsWith("+") ? t.c.sea(l) : l.startsWith("-") ? t.c.coral(l) : l.startsWith("@@") ? t.c.amber(l) : l);

export function view(v: View, cols: number, rows: number, t: Theme): string[] {
  const { c } = t;
  const s = v.sessions.find((x) => x.id === v.selected);
  const side = cols >= 90 ? Math.min(44, Math.floor(cols * 0.36)) : 0; // a narrow window shows only the open session
  const main = cols - side - (side ? 3 : 2);
  const body = rows - 5;

  const right: string[] = [];
  if (s) {
    right.push(spread(c.bold(s.title), `  ${c.dim(s.model)}`, main));
    right.push(spread(c.dim(`${s.branch ? `${s.branch}  ` : ""}${clock(s.seconds)}  ${s.tokens.toLocaleString("en")} tokens`), changes(s, t), main), "");
    const end: string[] = [];
    if (s.note) end.push("", ...wrap(s.note, main).map((l) => (s.state === "failed" ? c.coral(l) : c.dim(l))));
    if (s.ask) end.push("", c.amber(c.bold(`Run this command? It ${s.ask.why}.`)), `${c.amber("$")} ${s.ask.command}`);
    else if (s.state === "running") end.push("", `${c.amber(WINGS[v.tick % WINGS.length])} ${c.dim(s.doing ?? "thinking")}`);
    else if (s.state === "needs you") end.push("", c.amber(c.bold("Finished. Accept the changes, or reply to ask for more.")));
    const room = Math.max(0, body - right.length - (v.diff ? 0 : end.length));
    if (v.diff) right.push(...v.diff.slice(v.scroll, v.scroll + room).map((l) => diffColour(l.replace(/\t/g, "  "), t)));
    else {
      const log = logLines(s.events, main, t);
      const to = Math.max(Math.min(room, log.length), log.length - v.scroll);
      right.push(...log.slice(Math.max(0, to - room), to), ...end);
    }
  } else right.push("", "No sessions yet.", "", c.dim("Type a task below and press Enter. Each task gets its own copy of the repo, so"), c.dim("you can start several. @groq/<model> before a task picks another model."));

  const left = side ? list(v, side, body, t) : [];
  const rule = (joint: string) => c.deep(side ? "─".repeat(side) + joint + "─".repeat(cols - side - 1) : "─".repeat(cols));
  const keys: [string, string][] = v.input ? [["enter", "send"], ["esc", "back"]] : v.diff ? [["↑↓", "scroll"], ["d", "back to the log"]] : keysFor(s);
  // While typing, the end of the text stays in view.
  const typed = () => {
    let text = v.input!.text;
    while (width(text) > cols - width(v.input!.label) - 6) text = text.slice(1);
    return `${c.dim(v.input!.label)} ${text}${c.amber("▏")}`;
  };
  return [
    spread(` ${c.amber("\\v/")} ${c.bold("tern")}`, `${c.dim(v.limits.join("    "))} `, cols),
    rule("┬"),
    ...Array.from({ length: body }, (_, i) => (side ? fit(left[i] ?? "", side) + c.deep("│") + " " : " ") + fit(right[i] ?? "", main) + " "),
    rule("┴"),
    fit(` ${c.amber("›")} ${v.input ? typed() : v.message ? c.amber(v.message) : ""}`, cols),
    fit(` ${keys.map(([k, what]) => `${c.bold(k)} ${c.dim(what)}`).join("   ")}`, cols),
  ];
}
