// The tools behind read, edit and bash (done is judged by the gate). Each returns plain text for the
// model; a result that starts with "error:" tells it what to do differently.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { splitLines } from "./anchors.ts";
import { anchor, wholeFile, type EditStrategy, type FailureKind } from "./edit/strategy.ts";
import type { Guard } from "./gate.ts";
import type { Call } from "./repair.ts";
import { risk } from "./risky.ts";
import { clip, runCommand } from "./shell.ts";
import { ShellWatch, type Snapshot } from "./snapshot.ts";

export type ToolContext = {
  cwd: string;
  guard: Guard;
  signal?: AbortSignal;
  edit?: EditStrategy;
  failures?: Map<string, EditFailures>; // replace edits that failed, by file
  onEdit?: (failed?: FailureKind | "refused") => void; // every edit call: how it failed, or nothing when it applied
  snapshot?: Snapshot; // makes edits undoable and keeps them inside the workspace
  watch?: ShellWatch; // notes which files shell commands change
  confirm?: (command: string, why: string) => Promise<boolean>; // asked before a risky command; without it, all run
  maxChars?: number; // longest result of a read or a command, so one cannot fill a small context
  notesFile?: string; // the agent's own notes: outside the workspace, never part of a rollback
};

/** `count` leaves out failures that a fresh read would fix; `reread` is set by a read after a failure. */
export type EditFailures = { count: number; reread: boolean };

// After two failures that reading again did not fix, the model may send the whole file instead. Only for
// a file that one read shows in full, so it never overwrites lines it has not seen.
const mayWriteWhole = (ctx: ToolContext, file: string, current: string | null) =>
  ctx.edit?.id === "replace" && (ctx.failures?.get(file)?.count ?? 0) >= 2 &&
  current !== null && current.length <= Math.min(12_000, ctx.maxChars ?? 12_000) && splitLines(current).lines.length <= 400;

/** "/src/a.js" from a model usually means src/a.js in the workspace, unless that file really exists. */
function locate(cwd: string, path: string): string {
  const file = resolve(cwd, path);
  const inside = join(cwd, path);
  return /^\/(?!\/)/.test(path) && !existsSync(file) && existsSync(inside) ? inside : file;
}

function read(ctx: ToolContext, a: { path: string; offset?: number; limit?: number }): string {
  const file = locate(ctx.cwd, a.path);
  if (!existsSync(file)) return `error: no such file or directory: ${a.path}`;
  if (statSync(file).isDirectory()) {
    const names = readdirSync(file, { withFileTypes: true }).map((d) => (d.isDirectory() ? `${d.name}/` : d.name)).sort();
    return names.length > 300 ? `${names.slice(0, 300).join("\n")}\n(${names.length - 300} more entries)` : names.join("\n") || "(empty directory)";
  }
  const failed = ctx.failures?.get(file);
  if (failed) failed.reread = true;
  const bytes = readFileSync(file);
  if (bytes.subarray(0, 8000).includes(0)) return `error: ${a.path} is a binary file (${bytes.length} bytes). Inspect it with bash.`;
  const { lines } = splitLines(bytes.toString("utf8"));
  if (!lines.length) return `(${a.path} is empty)`;
  const from = Math.max(1, a.offset ?? 1);
  if (from > lines.length) return `error: ${a.path} has only ${lines.length} lines.`;
  let to = Math.min(lines.length, from + (a.limit ?? 400) - 1);
  if (ctx.maxChars) {
    let chars = 0;
    for (let n = from; n <= to; n++) if ((chars += lines[n - 1].length + 1) > ctx.maxChars) to = Math.max(from, n - 1);
  }
  const shown = (ctx.edit ?? anchor).view(lines, from, to).replace(/^(.{2000}).+$/gm, "$1 [line cut]");
  return to < lines.length ? `${shown}\n(lines ${from}-${to} of ${lines.length}; read with offset ${to + 1} for more)` : shown;
}

function edit(ctx: ToolContext, a: Record<string, unknown>): string {
  const s = ctx.edit ?? anchor;
  const path = String(a.path);
  const file = locate(ctx.cwd, path);
  if (ctx.guard.isProtected(file)) return ctx.onEdit?.("refused"), `error: ${path} is protected and read-only. Fix the code, not the tests or checks.`;
  if (statSync(file, { throwIfNoEntry: false })?.isDirectory()) return ctx.onEdit?.("refused"), `error: ${path || "."} is a directory. Give the path of a file.`;
  const current = existsSync(file) ? readFileSync(file, "utf8") : null;
  const r = !a.old && a.new && mayWriteWhole(ctx, file, current) ? wholeFile.apply(current, { text: a.new }) : s.apply(current, a);
  if (!r.ok) {
    ctx.onEdit?.(r.kind);
    const f = ctx.failures?.get(file) ?? { count: 0, reread: false };
    if (r.kind === "format" || (r.kind === "not_found" && f.reread)) f.count++;
    f.reread = false;
    ctx.failures?.set(file, f);
    return `error: ${r.error}${mayWriteWhole(ctx, file, current) ? " Or send the whole file: give only path and new, with the complete new text." : ""}`;
  }
  if (ctx.snapshot && !(ctx.notesFile && file === resolve(ctx.notesFile))) {
    try {
      ctx.snapshot.write(file, r.text);
    } catch (e) {
      ctx.onEdit?.("refused");
      throw e;
    }
  } else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, r.text);
  }
  ctx.onEdit?.();
  ctx.failures?.delete(file);
  const lines = splitLines(r.text).lines;
  const shown = s.view(lines, r.from - 2, Math.min(Math.max(r.from, r.to) + 2, r.from + 40));
  if (lines.length === r.to - r.from + 1) return `wrote ${lines.length} ${lines.length === 1 ? "line" : "lines"} to ${path}:\n${shown}`; // the whole file
  // The lines the edit replaced, so the model (and the diff view) can see what changed.
  const more = r.removed.length > 20 ? `\n(${r.removed.length - 20} more)` : "";
  const replaced = r.removed.length ? `\nreplaced:\n${r.removed.slice(0, 20).map((l) => `-${l}`).join("\n")}${more}` : "";
  const what = r.to < r.from ? `removed lines at ${r.from}` : `lines ${r.from}-${r.to} now read`;
  return `edited ${path}, ${what}:\n${shown}${replaced}`;
}

async function bash(ctx: ToolContext, a: { command: string; timeout?: number }): Promise<string> {
  const seconds = Math.min(Math.max(a.timeout ?? 120, 1), 600);
  const why = ctx.confirm && risk(a.command);
  if (why && !(await ctx.confirm!(a.command, why)))
    return `error: not run: this command ${why}, and the user did not allow it. Finish the task without it, or say in done that it is needed.`;
  const before = await ctx.watch?.state();
  const r = await runCommand(a.command, ctx.cwd, seconds * 1000, ctx.signal);
  const restored = ctx.guard.restore();
  if (before) ctx.snapshot?.addShell(ShellWatch.changed(before, (await ctx.watch?.state()) ?? null));
  const head = r.timedOut ? `timed out after ${seconds} s (killed)` : `exit ${r.exit}`;
  const note = restored.length ? `\nnote: this command changed protected files, so they were restored: ${restored.join(", ")}` : "";
  return `${head}\n${clip(r.output.trimEnd(), Math.min(12_000, ctx.maxChars ?? 12_000)) || "(no output)"}${note}`;
}

export async function runTool(call: Call, ctx: ToolContext): Promise<string> {
  try {
    if (call.name === "read") return read(ctx, call.args as any);
    if (call.name === "edit") return edit(ctx, call.args as any);
    if (call.name === "bash") return await bash(ctx, call.args as any);
    return `error: ${call.name} is handled by the harness`;
  } catch (e) {
    return `error: ${(e as Error).message}`;
  }
}
