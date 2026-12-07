import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { RunEvent } from "../src/agent.ts";
import { flight, resultLines, Ui, WINGS } from "../src/ui.ts";

const plain = { sea: String, deep: String, amber: String, coral: String, dim: String, bold: String } as any;

test("the tern flaps and flies across the sea, one cell a tick", () => {
  const frames = [0, 1, 2, 3].map((t) => flight(t, 12));
  frames.forEach((f, t) => {
    assert.equal(f.length, 12);
    assert.equal(f.indexOf(WINGS[t % 4]), t);
  });
  assert.notEqual(new Set(frames.map((f) => f.slice(f.indexOf("v") - 1, f.indexOf("v") + 2))).size, 1, "the wings move");
});

test("results are summarised: exit code and last lines, the changed lines, errors in one line", () => {
  assert.deepEqual(resultLines("bash", "exit 0\nok\n3 passed", plain), ["  └ exit 0 · 2 lines", "    ok", "    3 passed"]);
  assert.deepEqual(resultLines("bash", "exit 1\nFAIL x\n", plain).slice(0, 2), ["  └ exit 1 · 1 lines", "    FAIL x"]);
  assert.deepEqual(resultLines("edit", "edited a.js, lines 2-2 now read:\n1:ed|function add(a, b) {\n2:fc|  return a + b;\n3:a8|}\nreplaced:\n-  return a - b;", plain), [
    "  └ edited a.js (+1 −1)",
    "     1   function add(a, b) {",
    "       -   return a - b;",
    "     2 +   return a + b;",
    "     3   }",
  ]);
  // The same edit shown by a strategy without line tags.
  assert.deepEqual(resultLines("edit", "edited a.js, lines 2-2 now read:\nfunction add(a, b) {\n  return a + b;\n}\nreplaced:\n-  return a - b;", plain).slice(1), [
    "     1   function add(a, b) {",
    "       -   return a - b;",
    "     2 +   return a + b;",
    "     3   }",
  ]);
  assert.deepEqual(resultLines("read", "1:ab|x\n2:cd|y", plain), ["  └ 2 lines"]);
  assert.deepEqual(resultLines("edit", "error: tests/x is protected and read-only.", plain), ["  └ tests/x is protected and read-only."]);
});

test("without a terminal there are no colours or status-line tricks", () => {
  const out = new PassThrough() as unknown as NodeJS.WriteStream;
  let s = "";
  (out as unknown as PassThrough).on("data", (d) => (s += d));
  const ui = new Ui(out);
  ui.busy("thinking");
  ui.event({ type: "call", turn: 1, id: "c", name: "bash", args: { command: "npm test" } });
  ui.event({ type: "tool", turn: 1, id: "c", name: "bash", args: {}, result: "exit 0\nok" });
  ui.idle();
  assert.equal(s, "● bash npm test\n  └ exit 0 · 1 lines\n    ok\n");
});

test("a tool call written as text is held back; ordinary text streams", () => {
  const out = new PassThrough() as unknown as NodeJS.WriteStream;
  let s = "";
  (out as unknown as PassThrough).on("data", (d) => (s += d));
  const ui = new Ui(out);
  const reply: RunEvent = { type: "reply", turn: 1, raw: { text: "", calls: [] }, calls: [], bad: [], repairs: [], usage: { prompt: 0, completion: 0 } };
  for (const d of ["<tool_call><func", 'tion=bash><parameter=command>ls</parameter></function></tool_call>']) ui.text(d);
  ui.event(reply);
  for (const d of ["Reading the ", "code first."]) ui.text(d);
  ui.event(reply);
  ui.text("Ok.");
  ui.event(reply);
  assert.equal(s, "Reading the code first.\nOk.\n");
});

test("--record writes an asciicast v2 file that replays the session", () => {
  const out = new PassThrough() as unknown as NodeJS.WriteStream;
  const file = join(mkdtempSync(join(tmpdir(), "tern-cast-")), "demo.cast");
  const ui = new Ui(out, { record: file, color: false });
  ui.line("hello");
  const [header, first] = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(header.version, 2);
  assert.ok(header.width > 0 && header.height > 0);
  assert.equal(first[1], "o");
  assert.equal(first[2], "hello\n");
  assert.ok(typeof first[0] === "number" && first[0] >= 0);
});
