// The control center's themes, drawn by the real renderer with sample sessions.
//   node --experimental-strip-types scripts/themes.ts              look around: ←→ theme, ↑↓ session, q quit
//   node --experimental-strip-types scripts/themes.ts --only ice   start with one theme
//   node --experimental-strip-types scripts/themes.ts --time FILE  measure how fast this terminal draws frames
import { writeFileSync } from "node:fs";
import { emitKeypressEvents } from "node:readline";
import { parseArgs } from "node:util";
import type { RunEvent } from "../src/agent.ts";
import { Screen } from "../src/tui/screen.ts";
import { THEMES, type ThemeId } from "../src/tui/themes.ts";
import { view, type SessionView, type View } from "../src/tui/view.ts";

const { values: v } = parseArgs({ options: { only: { type: "string" }, time: { type: "string" } } });

const usage = { prompt: 0, completion: 0 };
const say = (text: string): RunEvent => ({ type: "reply", turn: 1, raw: { text, calls: [{ name: "x", arguments: "" }] }, calls: [], bad: [], repairs: [], usage });
const tool = (name: string, args: object, result: string): RunEvent => ({ type: "tool", turn: 1, id: "t", name, args, result });
const read = (path: string, lines: number) => tool("read", { path }, Array(lines).fill("x").join("\n"));
const edit = (path: string) => tool("edit", { path, old: "x" }, `edited ${path}, lines 1-1 now read:\na\nreplaced:\n-b`);
const ok = (command: string, out = "ok") => tool("bash", { command }, `exit 0\n${out}`);

const login: RunEvent[] = [
  read("src/auth.ts", 214), ok("npm test -- auth"), read("src/session.ts", 96), read("test/auth.test.ts", 140),
  say("The redirect is lost because the session check assigns instead of comparing. I'll fix that line and run the tests."),
  read("src/auth.ts", 60),
  tool("edit", { path: "src/auth.ts", old: "x" }, "edited src/auth.ts, lines 41-41 now read:\nexport function next(user: User | null, url: string) {\n  const target = safePath(url);\n  if (user === null) return login(target);\n  return target;\n}\nreplaced:\n-  if (user = null) return login(target);"),
  tool("bash", { command: "npm test -- auth" }, "exit 1\nnot ok 7 - keeps the query string\n  expected: '/orders?page=2'\n  actual:   '/orders'"),
  say("One test still fails: the query string is dropped in safePath."),
  read("src/paths.ts", 38),
  tool("edit", { path: "src/paths.ts", old: "x" }, "edited src/paths.ts, lines 12-12 now read:\n  const u = new URL(url, ORIGIN);\n  if (u.origin !== ORIGIN) return \"/\";\n  return u.pathname + u.search;\n}\nreplaced:\n-  return u.pathname;"),
];
const rename: RunEvent[] = [read("src/cli.ts", 80), ok("grep -rn -- --out src"), edit("src/cli.ts"), ok("npm test"), edit("README.md"), edit("test/cli.test.ts"), ok("npm test", "41 passed"),
  { type: "claim", claim: { accepted: true, checks: [{ command: "npm test", exit: 0 }] } } as unknown as RunEvent];
const parser: RunEvent[] = [read("src/csv.ts", 120), ok("npm test"), edit("src/csv.ts"), tool("bash", { command: "npm test" }, "exit 1\nTypeError: row is undefined"), edit("src/csv.ts"), tool("bash", { command: "npm test" }, "exit 1\nTypeError: row is undefined")];

const session = (id: string, title: string, state: SessionView["state"], events: RunEvent[], more: Partial<SessionView> = {}): SessionView => ({ id, title, state, events, model: "qwen3.8-27b on Groq", branch: `tern/${id}`, seconds: 252, tokens: 31_480, added: 0, removed: 0, ...more });
const state: View = {
  selected: "login",
  input: "",
  tick: 0,
  limits: ["Groq 212 of 1,000 requests today", "GPU free"],
  sessions: [
    session("login", "Fix the login redirect", "running", login, { doing: "running npm test -- auth", added: 2, removed: 2 }),
    session("tests", "Write redirect tests", "running", [], { parent: "login", seconds: 48 }),
    session("callers", "Find every caller", "done", [], { parent: "login" }),
    session("rename", "Rename --out to --output", "needs you", rename, { seconds: 331, tokens: 49_445, added: 18, removed: 6 }),
    session("csv", "Empty rows crash the CSV parser", "failed", parser, { seconds: 480, tokens: 51_344, added: 5, removed: 1 }),
    session("deps", "Update the date library", "queued", []),
  ],
};

const out = process.stdout;
const ids = Object.keys(THEMES) as ThemeId[];
let at = Math.max(0, ids.indexOf(v.only as ThemeId));
const screen = new Screen(out, THEMES[ids[at]]);
const draw = () => screen.draw(view(state, out.columns, out.rows, screen.theme));
const quit = () => (screen.stop(), process.exit(0));
process.stdin.setRawMode(true);
screen.start();

if (v.time) {
  // After each frame, ask the terminal where its cursor is. The answer comes once the frame is processed.
  const answer = () => new Promise<void>((r) => process.stdin.once("data", () => r()));
  const measure = async (n: number, full: boolean) => {
    const ms: number[] = [];
    let bytes = 0;
    for (let i = 0; i < n; i++) {
      state.tick++;
      if (full) screen.reset();
      const t0 = performance.now();
      bytes += Buffer.byteLength(draw());
      const got = answer();
      out.write("\x1b[6n");
      await got;
      ms.push(performance.now() - t0);
    }
    ms.sort((a, b) => a - b);
    return { frames: n, bytesPerFrame: Math.round(bytes / n), medianMs: +ms[n >> 1].toFixed(2), p99Ms: +ms[Math.floor(n * 0.99)].toFixed(2), maxMs: +ms[n - 1].toFixed(2) };
  };
  draw();
  const result = { size: `${out.columns}x${out.rows}`, changedRowsOnly: await measure(500, false), everyRow: await measure(500, true) };
  writeFileSync(v.time, JSON.stringify(result, null, 2));
  quit();
}

emitKeypressEvents(process.stdin);
process.stdin.on("keypress", (_s, key) => {
  const open = state.sessions.map((s) => s.id);
  const step = (n: number) => (state.selected = open[(open.indexOf(state.selected) + n + open.length) % open.length]);
  if (key.name === "q" || key.name === "escape" || (key.ctrl && key.name === "c")) quit();
  if (key.name === "down") step(1);
  if (key.name === "up") step(-1);
  if (key.name === "right" || key.name === "left") {
    at = (at + (key.name === "right" ? 1 : ids.length - 1)) % ids.length;
    screen.theme = THEMES[ids[at]];
    screen.reset();
  }
  draw();
});
out.on("resize", () => (screen.reset(), draw()));
setInterval(() => (state.tick++, (state.sessions[0].seconds += 0.12), draw()), 120);
draw();
