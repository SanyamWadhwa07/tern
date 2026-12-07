import { test } from "node:test";
import assert from "node:assert/strict";
import { stripVTControlCharacters as plain } from "node:util";
import type { RunEvent } from "../src/agent.ts";
import { fit, Screen, spread, width, wrap } from "../src/tui/screen.ts";
import { THEMES } from "../src/tui/themes.ts";
import { view, type SessionView, type View } from "../src/tui/view.ts";

const t = THEMES.lighthouse;

test("text is measured in cells, cut with its colours closed, and wrapped at spaces", () => {
  assert.equal(width(t.c.sea("abc")), 3);
  assert.equal(width("日本 🐦 é"), 9);
  assert.equal(fit("abc", 5), "abc  ");
  assert.equal(plain(fit(t.c.sea("abcdef"), 4)), "abc…");
  assert.ok(fit(t.c.sea("abcdef"), 4).endsWith("\x1b[39m"));
  assert.equal(width(fit("日本語", 4)), 4); // a wide character that would stick out is left off
  assert.equal(spread("a long title", " 12s", 10), "a lon… 12s");
  assert.deepEqual(wrap("fix the parser\nabcdefghijkl", 8), ["fix the", "parser", "abcdefgh", "ijkl"]);
});

test("only the rows that changed are written", () => {
  let out = "";
  const s = new Screen({ write: (x: string) => ((out += x), true) } as unknown as NodeJS.WriteStream, t);
  s.draw(["one", "two"]);
  assert.equal(s.draw(["one", "two"]), "");
  const frame = s.draw(["one", "TWO"]);
  assert.match(frame, /^\x1b\[\?2026h\x1b\[2;1H.*TWO.*\x1b\[\?2026l$/);
  assert.doesNotMatch(frame, /one/);
  s.stop();
  assert.ok(out.includes("\x1b]111\x07") && out.endsWith("\x1b[?1049l")); // the terminal gets its own look back
});

const tool = (name: string, args: object, result: string): RunEvent => ({ type: "tool", turn: 1, id: "t", name, args, result });
const session = (id: string, more: Partial<SessionView>): SessionView => ({ id, title: id, state: "running", model: "m", branch: `tern/${id}`, seconds: 65, tokens: 1200, added: 0, removed: 0, events: [], ...more });
const state: View = {
  selected: "login",
  limits: ["GPU free"],
  scroll: 0,
  tick: 0,
  sessions: [
    session("login", { doing: "running npm test", events: [tool("read", { path: "a.js" }, "x\ny"), tool("edit", { path: "a.js" }, "error: old was not found"), tool("bash", { command: "npm test" }, "exit 0\nok")] }),
    session("tests", { parent: "login", state: "done" }),
    session("rename", { state: "needs you", added: 3, removed: 1 }),
  ],
};

test("the control center: sessions with their flight paths on the left, the open session on the right", () => {
  const rows = view(state, 100, 20, t).map(plain);
  assert.match(rows[2], /^▌login +1m 05s │/);
  assert.match(rows[3], /^▌·x\$ \\v\/ ~/);
  assert.match(rows[4], /^  ╰─ tests +done/);
  assert.match(rows[6], /^ rename +needs you/);
  assert.match(rows[7], /\+3 −1/);
  const log = rows.map((r) => r.slice(38).trimEnd());
  assert.deepEqual(log.slice(5, 10), ["· a.js  2 lines", "x a.js (whole file)", "  old was not found", "$ npm test", "  exit 0 · 1 line"]);
  assert.ok(log.includes("\\v/ running npm test"));
});

test("every row fills the window exactly, at any size and in every theme", () => {
  for (const theme of Object.values(THEMES))
    for (const [cols, lines] of [[60, 12], [89, 24], [90, 24], [200, 50]])
      for (const selected of ["login", "rename", "gone"]) {
        const rows = view({ ...state, selected }, cols, lines, theme);
        assert.equal(rows.length, lines);
        assert.deepEqual([...new Set(rows.map(width))], [cols]);
      }
});
