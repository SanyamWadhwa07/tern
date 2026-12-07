// Sessions end to end, offline: real git repos and worktrees, the real agent loop, a scripted model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters as plain } from "node:util";
import { replace } from "../src/edit/strategy.ts";
import { Sessions, type Choice, type Session } from "../src/orchestrator/sessions.ts";
import { repoRoot } from "../src/orchestrator/worktree.ts";
import { serve } from "../src/serve.ts";
import { controlCenter, lock } from "../src/tui/app.ts";
import { scriptedModel, type Step } from "./fake.ts";

process.env.TERN_CONFIG = join(mkdtempSync(join(tmpdir(), "tern-cfg-")), "config.json"); // snapshots and records go next to it

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
function repo() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "tern-repo-")));
  git(root, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) git(root, "config", k, v);
  writeFileSync(join(root, "a.txt"), "one\ntwo\nthree\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "start");
  return root;
}

const edit = (old: string, text: string): Step => ({ calls: [{ name: "edit", args: { path: "a.txt", old, new: text } }] });
const done: Step = { calls: [{ name: "done", args: { summary: "ok" } }] };
const groq = (model: string): Choice => ({ provider: "groq", baseUrl: "https://api.groq.com/openai/v1", model });

/** A fetch that waits for `gate` first, and gives up when its request is cancelled. */
const held = (f: typeof fetch, gate?: Promise<void>): typeof fetch => async (url, init) => {
  if (gate) await Promise.race([gate, new Promise((_, no) => init!.signal!.addEventListener("abort", () => no(init!.signal!.reason)))]);
  return f(url, init);
};

/** A model per name, each with its own script. `gate` holds back a model's replies until it resolves. */
function open(root: string, scripts: Record<string, Step[]>, gate: Record<string, Promise<void>> = {}, home = mkdtempSync(join(tmpdir(), "tern-home-"))) {
  const models = Object.fromEntries(Object.entries(scripts).map(([k, steps]) => [k, scriptedModel(steps)]));
  const sessions = new Sessions({
    root, home, runsHome: join(home, "runs"), version: "test",
    run: { edit: replace, selfCheck: false },
    connect: (c) => ({ llm: { ...c, fetch: held(models[c.model].fetch, gate[c.model]) } }),
  });
  return { sessions, models, home };
}
async function until(what: () => unknown) {
  for (let i = 0; i < 400; i++) {
    if (what()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const settled = (s: Session) => until(() => !["queued", "running"].includes(s.state) && !s.startedAt);

test("a session works in its own worktree; accepting it adds one commit to your branch", async () => {
  const root = repo();
  writeFileSync(join(root, "mine.txt"), "not committed\n");
  const { sessions } = open(root, { m: [edit("two", "TWO"), { calls: [{ name: "done", args: { summary: "Made line two loud (e.g. as TWO). Nothing else changed." } }] }] });
  const s = sessions.start("The second line of a.txt is not loud enough for people who read it aloud. Shout it.", groq("m"));
  await settled(s);
  assert.equal(s.state, "needs you");
  assert.deepEqual([s.added, s.removed], [1, 1]);
  assert.match(s.note!, /1 uncommitted file is not included/);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\ntwo\nthree\n");
  assert.equal(git(root, "status", "--porcelain"), "?? mine.txt"); // .tern/ is ignored
  await sessions.accept(s);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\nTWO\nthree\n");
  assert.equal(git(root, "log", "--format=%s"), "Made line two loud (e.g. as TWO)\nstart");
  assert.equal(git(root, "branch", "--format=%(refname:short)"), "main");
  assert.ok(existsSync(join(root, "mine.txt")));
  assert.deepEqual([s.state, sessions.canResume(s)], ["done", false]);
});

test("a session can be accepted as soon as it shows as finished, and not before", async () => {
  const root = repo();
  const { sessions } = open(root, { m: [edit("two", "TWO"), done] });
  const s = sessions.start("Shout two", groq("m"));
  await assert.rejects(sessions.accept(s), /still running/);
  while (s.state !== "needs you") await new Promise((r) => setImmediate(r));
  await sessions.accept(s);
  assert.equal(git(root, "log", "--format=%s"), "Shout two\nstart");
  await assert.rejects(sessions.accept(s), /no changes to accept/);
});

test("a session that changes nothing after a reply says so", async () => {
  const { sessions } = open(repo(), { m: [edit("two", "TWO"), done, done] });
  const s = sessions.start("Shout two", groq("m"));
  await settled(s);
  assert.equal(s.note, undefined);
  sessions.resume(s, "Shout three too.");
  await settled(s);
  assert.deepEqual([s.state, s.note], ["needs you", "It changed nothing after your reply."]);
});

test("a conflict leaves your branch as it was, and the session can still be discarded, with its changes saved", async () => {
  const root = repo();
  const { sessions, home } = open(root, { m: [edit("two", "TWO"), done] });
  const s = sessions.start("Shout two", groq("m"));
  await settled(s);
  writeFileSync(join(root, "a.txt"), "one\n2\nthree\n");
  git(root, "commit", "-qam", "mine");
  await assert.rejects(sessions.accept(s), /does not fit your branch as it is now, so nothing was changed/);
  assert.equal(git(root, "status", "--porcelain"), "");
  assert.equal(git(root, "log", "--format=%s"), "mine\nstart");
  const patch = await sessions.discard(s);
  assert.match(readFileSync(patch!, "utf8"), /^\+TWO$/m);
  assert.equal(git(root, "branch", "--format=%(refname:short)"), "main");
  assert.deepEqual([sessions.list.length, readdirSync(home).filter((f) => f.endsWith(".json")).length], [0, 0]);
});

test("sessions on one Groq model take turns; another model runs beside them", async () => {
  let release = () => {};
  const wait = new Promise<void>((r) => (release = r));
  const { sessions } = open(repo(), { a: [done], b: [done] }, { a: wait });
  const [first, second, other] = [sessions.start("first", groq("a")), sessions.start("second", groq("a")), sessions.start("other", groq("b"))];
  await settled(other);
  assert.deepEqual([first.state, second.state, other.state], ["running", "queued", "done"]);
  release();
  await settled(second);
  assert.deepEqual([first.state, second.state], ["done", "done"]);
});

test("a paused session goes on with its conversation, also after Tern was closed", async () => {
  const root = repo();
  const { sessions, home } = open(root, { m: [edit("two", "TWO"), done] }, { m: new Promise(() => {}) });
  const s = sessions.start("Shout two", groq("m"));
  await until(() => s.doing === "thinking");
  await sessions.close();
  assert.equal(s.state, "paused");

  const again = open(root, { m: [edit("two", "TWO"), done] }, {}, home);
  const back = again.sessions.list[0];
  assert.equal(back.state, "paused");
  again.sessions.resume(back, "And be quick.");
  await settled(back);
  assert.equal(back.state, "needs you");
  assert.deepEqual(again.models.m.requests[0].body.messages.slice(1).map((m: any) => m.content), ["Shout two", "And be quick."]);
});

test("a long rate limit pauses the session, and it continues by itself", async () => {
  const { sessions } = open(repo(), { m: [done] });
  const connect = (sessions as any).o.connect;
  (sessions as any).o.connect = (c: Choice) => ({ llm: { ...c, fetch: async () => new Response('{"error":"daily"}', { status: 429, headers: { "retry-after": "1180" } }) } });
  const s = sessions.start("x", groq("m"));
  await settled(s);
  assert.equal(s.state, "paused");
  assert.match(s.note!, /^The rate limit for m is used up\. This session continues by itself at \d\d:\d\d/);
  const other = sessions.start("y", groq("m"));
  await settled(other);
  await sessions.pause(other); // what quitting does
  assert.deepEqual([other.state, other.note, other.retry], ["paused", "Stopped at the rate limit for m.", undefined]);
  (sessions as any).o.connect = connect;
  (s.retry as any)._onTimeout(); // the time has come
  await settled(s);
  assert.equal(s.state, "done");
});

test("the control center by keyboard: a pasted task, a risky command refused, accept, quit", async () => {
  const root = repo();
  const m = scriptedModel([{ calls: [{ name: "bash", args: { command: "git push" } }] }, edit("two", "TWO"), done]);
  const input = Object.assign(new PassThrough(), { setRawMode: () => {} });
  let shown = "";
  const output = Object.assign(new PassThrough(), { columns: 120, rows: 30 }).on("data", (d) => (shown += plain(String(d))));
  const sees = async (text: string) => (await until(() => shown.includes(text)), (shown = ""));
  const over = controlCenter({
    root, version: "test", choice: groq("m"), input: input as any, output: output as any, saveTheme: () => {},
    pick: () => assert.fail("no @model was given"),
    run: { edit: replace, selfCheck: false },
    connect: (c) => ({ llm: { ...c, fetch: m.fetch } }),
  });
  await sees("No sessions yet.");
  assert.throws(() => (writeFileSync(join(root, ".tern", "lock"), String(process.ppid)), lock(root)), /already open/);
  input.write("\x1b[200~Shout two\nqax\x1b[201~"); // "q", "a" and "x" are text here, not keys
  await sees("Shout two qax");
  input.write("\r");
  await sees("Run this command? It pushes to a remote.");
  input.write("x");
  await sees("Accept the changes, or reply to ask for more.");
  input.write("a");
  await sees("accept as one commit: Shout two");
  input.write(" again\r");
  await sees("Accepted: one new commit on your branch.");
  input.write("q");
  await over;
  assert.equal(m.requests[0].body.messages[1].content, "Shout two\nqax");
  assert.match(m.requests[1].body.messages.at(-1).content, /^error: not run: this command pushes to a remote/);
  assert.equal(git(root, "log", "--format=%s"), "Shout two again\nstart");
  assert.ok(!existsSync(join(root, ".tern", "lock")));
  assert.ok(existsSync(join(dirname(process.env.TERN_CONFIG!), "sessions")));
});

test("tern serve: start, read the log, see the diff, accept, and a clear error", async () => {
  const root = repo();
  const m = scriptedModel([edit("two", "TWO"), done]);
  const input = new PassThrough();
  const got: any[] = [];
  const output = new PassThrough().on("data", (d) => got.push(...String(d).trim().split("\n").map((l) => JSON.parse(l))));
  const say = (c: object) => input.write(`${JSON.stringify(c)}\n`);
  const over = serve({
    root, version: "test", choice: groq("m"), config: {}, input, output,
    pick: () => assert.fail("no model was given"),
    run: { edit: replace, selfCheck: false },
    connect: (c) => ({ llm: { ...c, fetch: m.fetch } }),
  });
  const last = (type: string) => got.findLast((x) => x.type === type);
  say({ do: "start", task: "Shout two" });
  await until(() => last("state")?.sessions[0]?.state === "needs you");
  const s = last("state").sessions[0];
  assert.deepEqual([s.path, s.suggested, s.model, s.added, s.removed], ["e", "Shout two", "m on Groq", 1, 1]);
  assert.deepEqual(last("log").entries.map((e: any) => [e.kind, e.text]), [["edit", "a.txt"], ["done", "ok"]]);
  say({ do: "diff", id: s.id });
  await until(() => last("diff"));
  assert.match(last("diff").text, /^\+TWO$/m);
  say({ do: "accept", id: s.id, message: "Louder" });
  say({ do: "pause", id: "nope" });
  await until(() => last("state").sessions[0].state === "done" && last("error"));
  assert.equal(last("error").text, "There is no session nope.");
  assert.equal(git(root, "log", "--format=%s"), "Louder\nstart");
  input.end();
  await over;
  assert.ok(!existsSync(join(root, ".tern", "lock")));
});

test("a folder that is not a repo, or has no commit yet, has no sessions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tern-none-"));
  assert.equal(await repoRoot(dir), undefined);
  git(dir, "init", "-q");
  assert.equal(await repoRoot(dir), undefined);
});
