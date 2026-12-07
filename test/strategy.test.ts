// The three edit strategies: each applies a change to text and says why when it cannot.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/agent.ts";
import { hashLine } from "../src/anchors.ts";
import { anchor, replace, wholeFile } from "../src/edit/strategy.ts";
import { Llm } from "../src/llm.ts";
import { editSpec, systemPrompt, tools } from "../src/prompt.ts";
import { repairCalls } from "../src/repair.ts";
import { scriptedModel } from "./fake.ts";

const src = "function add(a, b) {\n  return a - b;\n}\n";
const fixed = "function add(a, b) {\n  return a + b;\n}\n";

test("all three strategies make the same fix", () => {
  const a = anchor.apply(src, { start: `2:${hashLine("  return a - b;")}`, text: "  return a + b;" });
  const r = replace.apply(src, { old: "a - b", new: "a + b" });
  const w = wholeFile.apply(src, { text: fixed });
  for (const x of [a, r, w]) assert.ok(x.ok && x.text === fixed);
  assert.ok(a.ok && r.ok);
  assert.deepEqual([a.from, a.to, a.removed], [2, 2, ["  return a - b;"]]);
  assert.deepEqual([r.from, r.to, r.removed], [2, 2, ["  return a - b;"]]);
});

test("failures are classified: format, not found, stale, ambiguous", () => {
  const kind = (x: ReturnType<typeof anchor.apply>) => (x.ok ? "ok" : x.kind);
  assert.equal(kind(anchor.apply(src, { start: "2", text: "x" })), "format"); // a bare line number, no hash
  assert.equal(kind(anchor.apply(src, { start: "9:ab", text: "x" })), "not_found");
  assert.equal(kind(anchor.apply(src, { start: `2:${hashLine("something else")}`, text: "x" })), "stale");
  assert.equal(kind(replace.apply(src, { old: "a * b", new: "a + b" })), "not_found");
  assert.equal(kind(replace.apply(src, { old: "a", new: "x" })), "ambiguous");
  assert.equal(kind(replace.apply(src, { old: "", new: "x" })), "format");
  assert.equal(kind(replace.apply(null, { old: "a", new: "x" })), "not_found");
});

test("replace works in a file with Windows line endings, and keeps them", () => {
  const r = replace.apply("a\r\nb\r\nc\r\n", { old: "a\nb\n", new: "a\nB\nB2\n" });
  assert.deepEqual(r, { ok: true, text: "a\r\nB\r\nB2\r\nc\r\n", from: 1, to: 3, removed: ["a", "b"] });
  const gone = replace.apply("a\nb\nc\n", { old: "b\n", new: "" });
  assert.deepEqual(gone, { ok: true, text: "a\nc\n", from: 2, to: 1, removed: ["b"] });
});

test("a whole-file write that drops most of the file is refused", () => {
  const file = Array.from({ length: 12 }, (_, i) => `line ${i}\n`).join("");
  const first = (n: number) => file.split("\n").slice(0, n).join("\n");
  for (const s of [wholeFile, anchor]) {
    const r = s.apply(file, { text: first(5) });
    assert.deepEqual([r.ok, !r.ok && r.kind], [false, "cut_short"]);
    assert.equal(s.apply(file, { text: first(6) }).ok, true);
  }
  assert.equal(wholeFile.apply("a\nb\nc\n", { text: "a" }).ok, true); // a short file may shrink
});

test("every strategy can create a file, and whole-file always ends with a newline", () => {
  assert.deepEqual(anchor.apply(null, { text: "a" }), { ok: true, text: "a\n", from: 1, to: 1, removed: [] });
  assert.deepEqual(replace.apply(null, { new: "a\nb" }), { ok: true, text: "a\nb\n", from: 1, to: 2, removed: [] });
  assert.deepEqual(wholeFile.apply(null, { text: "a\n" }), { ok: true, text: "a\n", from: 1, to: 1, removed: [] });
});

test("the prompt, the tool schema and the repair table follow the strategy", () => {
  assert.match(systemPrompt("/app", undefined, replace), /- edit: change a file: give old \(the exact text/);
  assert.doesNotMatch(systemPrompt("/app", undefined, replace), /N:hh/);
  const schema = (tools(wholeFile)[1] as any).function.parameters;
  assert.deepEqual([Object.keys(schema.properties), schema.required], [["path", "text"], ["path", "text"]]);
  // A model that says old_string and new_string, as Claude Code's tool does, is understood.
  const r = repairCalls([{ id: "c", name: "str_replace", arguments: '{"file_path": "a.js", "old_string": "x", "new_string": "y"}' }], "", editSpec(replace));
  assert.deepEqual(r.calls[0].args, { path: "a.js", old: "x", new: "y" });
});

test("the agent loop works end to end with find-and-replace edits", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "tern-replace-"));
  writeFileSync(join(cwd, "math.js"), src);
  const m = scriptedModel([
    { calls: [{ name: "read", args: { path: "math.js" } }] },
    { calls: [{ name: "edit", args: { path: "math.js", old: "a - b", new: "a + b" } }] },
    { calls: [{ name: "bash", args: { command: 'node -e "console.log(1)"' } }] },
    { calls: [{ name: "done", args: { summary: "fixed" } }] },
  ]);
  const r = await run({ llm: new Llm({ baseUrl: "http://fake/v1", model: "m", fetch: m.fetch }), task: "Fix add().", cwd, edit: replace });
  assert.equal(r.status, "done");
  assert.equal(readFileSync(join(cwd, "math.js"), "utf8"), fixed);
  const sent = m.requests[1].body;
  assert.equal(sent.messages.at(-1).content, src.trimEnd()); // read shows plain text, no line tags
  assert.deepEqual(Object.keys(sent.tools[1].function.parameters.properties), ["path", "old", "new"]);
  assert.match(m.requests[2].body.messages.at(-1).content, /^edited math\.js, lines 2-2 now read:[\s\S]*replaced:\n- {2}return a - b;$/);
});
