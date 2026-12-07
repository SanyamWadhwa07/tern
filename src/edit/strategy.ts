// Three ways for a model to change a file, behind one interface. Which one a model handles best is
// measured, not assumed: the first Tern shipped only line anchors, and a 9B model got 25 of 56 of
// those edits rejected while its whole-file writes all applied.
//   anchor   name lines by the tags that read shows ("12:a3"), send only the new lines
//   replace  send the exact old text and the new text
//   whole    send the complete new file
// apply() is pure (text in, text out), so the same code serves the edit tool and the probe's scorer.
import { anchored, applyEdit, joinLines, splitLines, type EditFailure } from "../anchors.ts";

export type FailureKind = EditFailure | "ambiguous" | "cut_short";
export type Applied =
  | { ok: true; text: string; from: number; to: number; removed: string[] } // lines from..to hold the new text
  | { ok: false; error: string; kind: FailureKind };

export type EditStrategy = {
  id: "anchor" | "replace" | "whole";
  /** How read shows lines from..to (1-based, inclusive). */
  view(lines: string[], from: number, to: number): string;
  /** `current` is null when the file does not exist yet. */
  apply(current: string | null, args: Record<string, unknown>): Applied;
  prompt: { read: string; edit: string; retry: string }; // lines of the system prompt
  tool: { description: string; properties: Record<string, string>; required: string[] }; // the edit tool's schema
  aliases: Record<string, string>; // argument names models use by mistake, for the repair layer
};

const fileAliases = { file_path: "path", filepath: "path", file: "path", filename: "path" };
const plain = (lines: string[], from: number, to: number) => lines.slice(Math.max(1, from) - 1, to).join("\n");
const endNewline = (text: string) => (text === "" || text.endsWith("\n") ? text : text + "\n");

function whole(args: Record<string, unknown>, current: string | null): Applied {
  const given = endNewline(String(args.text ?? ""));
  const text = current?.includes("\r\n") ? given.replace(/\r?\n/g, "\r\n") : given; // read showed plain "\n" lines
  const lines = splitLines(text).lines;
  const removed = current === null ? [] : splitLines(current).lines;
  // Asked for the whole file, small models sometimes send only the function they changed.
  if (removed.length >= 10 && lines.length < removed.length / 2)
    return { ok: false, kind: "cut_short", error: `this would replace all ${removed.length} lines of the file with ${lines.length}. Send the complete file, including the lines you did not change. To delete most of a file on purpose, use bash.` };
  return { ok: true, text, from: 1, to: lines.length, removed };
}

export const anchor: EditStrategy = {
  id: "anchor",
  view: anchored,
  apply(current, args) {
    if (args.start === undefined && args.after === undefined) return whole(args, current);
    if (current === null) return { ok: false, kind: "not_found", error: "the file does not exist. To create it, call edit with only path and text." };
    const before = splitLines(current);
    const r = applyEdit(before, args as { start?: string; end?: string; after?: string; text: string });
    if (!r.ok) return r;
    const removed = before.lines.slice(r.from - 1, r.from - 1 + (before.lines.length - r.file.lines.length + (r.to - r.from + 1)));
    return { ok: true, text: joinLines(r.file), from: r.from, to: r.to, removed };
  },
  prompt: {
    read: "show a file with each line tagged N:hh|text, or list a directory.",
    edit: 'change a file using those tags. Replace lines with start (and end), insert with after ("0" is the top), or give only path and text to write the whole file.',
    retry: "If an edit is rejected because a line changed, use the fresh tags in the error.",
  },
  tool: {
    description: "Change a file. start/end replace those lines with text (empty text deletes). after inserts text after that line. Neither: write the whole file.",
    properties: { path: "File", text: "New lines", start: 'Anchor like "12:a3"', end: "Last anchor to replace, default start", after: 'Anchor to insert after, "0" for the top' },
    required: ["path", "text"],
  },
  aliases: {
    ...fileAliases,
    content: "text", contents: "text", new_text: "text", new_content: "text", new_string: "text", replacement: "text", code: "text",
    start_line: "start", from: "start", line: "start", anchor: "start", end_line: "end", to: "end", insert_after: "after", after_line: "after",
  },
};

export const replace: EditStrategy = {
  id: "replace",
  view: plain,
  apply(current, args) {
    // read shows plain "\n" lines, so that is what comes back, whatever the file itself uses.
    const eol = (s: unknown) => (current?.includes("\r\n") ? String(s ?? "").replace(/\r?\n/g, "\r\n") : String(s ?? ""));
    const oldText = eol(args.old);
    const newText = eol(args.new);
    if (current === null) return oldText === "" ? whole({ text: newText }, null) : { ok: false, kind: "not_found", error: "the file does not exist. To create it, give only path and new." };
    if (oldText === "") return { ok: false, kind: "format", error: "old is empty. Give the exact text to replace, copied from the file." };
    const at = current.indexOf(oldText);
    if (at < 0) return { ok: false, kind: "not_found", error: "old was not found in the file. Read the file again and copy the text exactly, including spaces." };
    if (current.indexOf(oldText, at + 1) >= 0) return { ok: false, kind: "ambiguous", error: "old appears more than once. Include more surrounding lines so it matches one place." };
    const text = current.slice(0, at) + newText + current.slice(at + oldText.length);
    const from = current.slice(0, at).split("\n").length;
    // Report whole lines, also when old was only part of one.
    const count = (s: string) => s.split("\n").length - (oldText.endsWith("\n") && (s === "" || s.endsWith("\n")) ? 1 : 0);
    return { ok: true, text, from, to: from + count(newText) - 1, removed: splitLines(current).lines.slice(from - 1, from - 1 + count(oldText)) };
  },
  prompt: {
    read: "show a file, or list a directory.",
    edit: "change a file: give old (the exact text to replace, copied from the file, with enough lines to match one place) and new. To create a file, give only path and new.",
    retry: "If an edit is rejected because old was not found, read the file again and copy the text exactly.",
  },
  tool: {
    description: "Change a file by replacing old with new. old must match exactly one place. To create a file, give only path and new.",
    properties: { path: "File", old: "Exact text to replace", new: "Text to put in its place" },
    required: ["path", "new"],
  },
  aliases: {
    ...fileAliases,
    old_string: "old", old_text: "old", old_str: "old", search: "old", find: "old", original: "old",
    new_string: "new", new_text: "new", new_str: "new", replacement: "new", replace: "new", text: "new", content: "new",
  },
};

export const wholeFile: EditStrategy = {
  id: "whole",
  view: plain,
  apply: (current, args) => whole(args, current),
  prompt: {
    read: "show a file, or list a directory.",
    edit: "write a file: give path and the complete new text of the file.",
    retry: "When you change a file, send the whole file, including the lines you did not change.",
  },
  tool: {
    description: "Write a file. text is the complete new content of the file.",
    properties: { path: "File", text: "The whole file" },
    required: ["path", "text"],
  },
  aliases: { ...fileAliases, content: "text", contents: "text", new_text: "text", new_content: "text", code: "text" },
};

export const STRATEGIES = { anchor, replace, whole: wholeFile };
