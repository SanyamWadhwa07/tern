// A line diff for the review at the end of a run.
import { splitLines } from "./anchors.ts";
import type { Change } from "./snapshot.ts";

export type DiffLine = { kind: " " | "+" | "-" | "@"; text: string };
export type FileDiff = { path: string; what: "new" | "deleted" | "changed"; added: number; removed: number; lines: DiffLine[] };

const CONTEXT = 3;
const MAX_CELLS = 4_000_000; // past this, the changed middle is shown as one block instead of line by line

function compare(a: string[], b: string[]): DiffLine[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const same = (text: string): DiffLine => ({ kind: " ", text });
  const out = a.slice(0, head).map(same);
  let i = 0;
  let j = 0;
  if (x.length * y.length <= MAX_CELLS) {
    // common[i][j]: the longest run of shared lines from x[i] and y[j] on.
    const w = y.length + 1;
    const common = new Uint32Array((x.length + 1) * w);
    for (let p = x.length - 1; p >= 0; p--)
      for (let q = y.length - 1; q >= 0; q--) common[p * w + q] = x[p] === y[q] ? common[(p + 1) * w + q + 1] + 1 : Math.max(common[(p + 1) * w + q], common[p * w + q + 1]);
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) out.push(same(x[i++])), j++;
      else if (common[(i + 1) * w + j] >= common[i * w + j + 1]) out.push({ kind: "-", text: x[i++] });
      else out.push({ kind: "+", text: y[j++] });
    }
  }
  for (; i < x.length; i++) out.push({ kind: "-", text: x[i] });
  for (; j < y.length; j++) out.push({ kind: "+", text: y[j] });
  return [...out, ...a.slice(a.length - tail).map(same)];
}

/** The changed lines of one file with 3 lines around them. "@" lines give the new line number. */
export function diffFile(c: Change): FileDiff {
  const what = !c.before ? "new" : !c.after ? "deleted" : "changed";
  if ([c.before, c.after].some((b) => b?.subarray(0, 8000).includes(0))) return { path: c.path, what, added: 0, removed: 0, lines: [{ kind: "@", text: "binary file" }] };
  const all = compare(splitLines(c.before?.toString("utf8") ?? "").lines, splitLines(c.after?.toString("utf8") ?? "").lines);
  const near = new Set<number>();
  all.forEach((l, i) => {
    if (l.kind !== " ") for (let k = i - CONTEXT; k <= i + CONTEXT; k++) near.add(k);
  });
  const lines: DiffLine[] = [];
  let n = 1;
  all.forEach((l, i) => {
    if (near.has(i)) {
      if (!near.has(i - 1) || i === 0) lines.push({ kind: "@", text: `line ${n}` });
      lines.push(l);
    }
    if (l.kind !== "-") n++;
  });
  if (!lines.length) lines.push({ kind: "@", text: "only line endings or the last newline changed" });
  return { path: c.path, what, added: all.filter((l) => l.kind === "+").length, removed: all.filter((l) => l.kind === "-").length, lines };
}
