// The edit check's own machinery: items are well-formed, and a perfect answer scores as correct under
// every strategy while a near-miss does not. No model involved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hashLine, splitLines } from "../src/anchors.ts";
import { STRATEGIES } from "../src/edit/strategy.ts";
import { makeItems, messagesFor, score } from "../bench/fit/paired-check.ts";

const file = (name: string) =>
  Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? `  if (${name.replace(/\W/g, "_")}_${i} === ${i}) total = total + 1;` : i % 3 === 1 ? `  const ready_${i} = count_${i} < ${i} && true;` : `  // note ${i}`)).join("\n") + "\n";
const call = (args: object) => ({ text: "", calls: [{ id: "c", name: "edit", arguments: JSON.stringify(args) }] });

test("items plant exactly one change, on a line that is unique in the file", () => {
  const items = makeItems(20, file);
  assert.equal(items.length, 20);
  assert.equal(new Set(items.map((i) => i.id)).size, 20);
  for (const it of items) {
    const a = splitLines(it.original).lines, b = splitLines(it.mutated).lines;
    assert.deepEqual(a.map((l, i) => l !== b[i]).filter(Boolean).length, 1);
    assert.equal(b[it.line - 1].trim(), it.shownLine);
    assert.ok(b[it.line - 1].includes(it.wrong) && a[it.line - 1].includes(it.right));
  }
  assert.deepEqual(makeItems(20, file).map((i) => i.id), items.map((i) => i.id), "same seed, same items");
});

test("a perfect answer is correct under each strategy; a near miss is not", () => {
  for (const it of makeItems(6, file)) {
    const bad = splitLines(it.mutated).lines[it.line - 1], good = splitLines(it.original).lines[it.line - 1];
    assert.equal(score(it, STRATEGIES.anchor, call({ path: it.file, start: `${it.line}:${hashLine(bad)}`, text: good })).correct, true);
    assert.equal(score(it, STRATEGIES.replace, call({ path: it.file, old: bad, new: good })).correct, true);
    assert.equal(score(it, STRATEGIES.whole, call({ path: it.file, text: it.original })).correct, true);
    // Right idea, wrong bytes: indentation lost.
    assert.deepEqual(score(it, STRATEGIES.replace, call({ path: it.file, old: bad, new: good.trim() })).kind, "wrong_result");
    assert.equal(score(it, STRATEGIES.anchor, call({ path: it.file, start: String(it.line), text: good })).kind, "format");
    assert.equal(score(it, STRATEGIES.whole, { text: "I fixed it.", calls: [] }).kind, "no_call");
  }
});

test("each strategy shows the file its own way and names the bug the same way", () => {
  const [it] = makeItems(1, file);
  const anchorView = messagesFor(it, STRATEGIES.anchor)[1].content;
  const plainView = messagesFor(it, STRATEGIES.replace)[1].content;
  assert.match(anchorView, /\n1:[0-9a-f]{2}\|/);
  assert.doesNotMatch(plainView, /\n1:[0-9a-f]{2}\|/);
  for (const v of [anchorView, plainView]) assert.ok(v.includes(`\`${it.wrong}\` should be \`${it.right}\``));
});
