// The rollback contract: what is saved, what is put back, and what is left alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/agent.ts";
import { diffFile } from "../src/diff.ts";
import { wholeFile } from "../src/edit/strategy.ts";
import { Llm } from "../src/llm.ts";
import { Snapshot } from "../src/snapshot.ts";
import { reviewLines } from "../src/ui.ts";
import { scriptedModel } from "./fake.ts";

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "tern-snap-"));
  const cwd = join(root, "work");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "a.txt"), "one\r\ntwo\r\n");
  return { root, cwd, home: join(root, "home"), text: (p: string) => readFileSync(join(cwd, p), "utf8") };
}

test("rollback restores edited files byte for byte and removes created ones with their folders", () => {
  const w = workspace();
  const s = Snapshot.start(w.cwd, w.home);
  assert.equal(existsSync(w.home), false); // nothing on disk before the first edit
  s.write("a.txt", "ONE\n");
  s.write("a.txt", "ONE again\n");
  s.write("new/deep/b.txt", "b\n");
  assert.equal(w.text("new/deep/b.txt"), "b\n");
  assert.deepEqual(s.changes().map((c) => c.path), ["a.txt", "new/deep/b.txt"]);
  assert.deepEqual(s.rollback(), { restored: ["a.txt", "new/deep/b.txt"], skipped: [] });
  assert.equal(w.text("a.txt"), "one\r\ntwo\r\n");
  assert.deepEqual(readdirSync(w.cwd), ["a.txt"]); // no temp files, no empty folders
  assert.deepEqual(Snapshot.list(w.cwd, w.home), []);
});

test("a file changed or deleted since Tern wrote it is left alone, and its original is named", () => {
  const w = workspace();
  writeFileSync(join(w.cwd, "gone.txt"), "g\n");
  const s = Snapshot.start(w.cwd, w.home);
  s.write("a.txt", "tern\n");
  s.write("gone.txt", "tern\n");
  s.write("ok.txt", "tern\n");
  writeFileSync(join(w.cwd, "a.txt"), "the user's work\n");
  rmSync(join(w.cwd, "gone.txt"));
  const r = s.rollback();
  assert.deepEqual(r.restored, ["ok.txt"]);
  assert.deepEqual(r.skipped.map((x) => [x.path, x.why]), [["a.txt", "changed since Tern wrote it"], ["gone.txt", "deleted since Tern wrote it"]]);
  assert.equal(w.text("a.txt"), "the user's work\n");
  assert.equal(readFileSync(r.skipped[0].original!, "utf8"), "one\r\ntwo\r\n");
});

test("edits stay inside the workspace, also through a link", () => {
  const w = workspace();
  writeFileSync(join(w.root, "outside.txt"), "safe\n");
  mkdirSync(join(w.root, "other"));
  symlinkSync(join(w.root, "other"), join(w.cwd, "link"), "junction");
  const s = Snapshot.start(w.cwd, w.home);
  for (const path of ["../outside.txt", join(w.root, "outside.txt"), "link/x.txt", "."]) assert.throws(() => s.write(path, "x"), /outside the working directory/, path);
  assert.equal(readFileSync(join(w.root, "outside.txt"), "utf8"), "safe\n");
  assert.deepEqual(readdirSync(join(w.root, "other")), []);
});

test("rollback does not follow a folder that became a link after the edit", () => {
  const w = workspace();
  const s = Snapshot.start(w.cwd, w.home);
  s.write("dir/x.txt", "tern\n");
  rmSync(join(w.cwd, "dir"), { recursive: true });
  mkdirSync(join(w.root, "other"));
  writeFileSync(join(w.root, "other", "x.txt"), "tern\n");
  symlinkSync(join(w.root, "other"), join(w.cwd, "dir"), "junction");
  assert.equal(s.rollback().skipped[0].why, "it now leads somewhere else");
  assert.equal(readFileSync(join(w.root, "other", "x.txt"), "utf8"), "tern\n");
});

test("a killed run is found again by the next one and can be rolled back", () => {
  const w = workspace();
  const script = `import { Snapshot } from ${JSON.stringify(new URL("../src/snapshot.ts", import.meta.url).href)};
    Snapshot.start(process.argv[1], process.argv[2]).write("a.txt", "half done"); process.kill(process.pid, "SIGKILL");`;
  spawnSync(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "--input-type=module", "-e", script, w.cwd, w.home]);
  assert.equal(w.text("a.txt"), "half done");
  const [s] = Snapshot.list(w.cwd, w.home);
  assert.equal(s.interrupted, true);
  assert.deepEqual(s.rollback().restored, ["a.txt"]);
  assert.equal(w.text("a.txt"), "one\r\ntwo\r\n");
});

test("killed between the manifest and the write: the untouched file counts as already restored", () => {
  const w = workspace();
  const s = Snapshot.start(w.cwd, w.home);
  s.write("a.txt", "tern\n");
  writeFileSync(join(w.cwd, "a.txt"), "one\r\ntwo\r\n"); // as if the rename never happened
  assert.deepEqual(s.rollback(), { restored: [], skipped: [] });
});

test("an edit keeps the file's permissions", { skip: process.platform === "win32" }, () => {
  const w = workspace();
  chmodSync(join(w.cwd, "a.txt"), 0o755);
  const s = Snapshot.start(w.cwd, w.home);
  s.write("a.txt", "x\n");
  assert.equal(statSync(join(w.cwd, "a.txt")).mode & 0o777, 0o755);
  s.rollback();
  assert.equal(statSync(join(w.cwd, "a.txt")).mode & 0o777, 0o755);
});

test("in a run: edits can be rolled back, shell changes are reported, notes are neither", async () => {
  const w = workspace();
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: w.cwd, stdio: "pipe" });
  writeFileSync(join(w.cwd, "old.txt"), "dirty before the run\n");
  git("init", "-q");
  git("add", "a.txt");
  git("commit", "-qm", "start");
  const notesFile = join(w.root, "notes.md");
  const snapshot = Snapshot.start(w.cwd, w.home);
  const model = scriptedModel([
    { calls: [{ name: "edit", args: { path: "a.txt", text: "one\nTWO" } }] },
    { calls: [{ name: "edit", args: { path: notesFile, text: "plan" } }] },
    { calls: [{ name: "edit", args: { path: "../escape.txt", text: "no" } }] },
    { calls: [{ name: "bash", args: { command: `node -e "require('fs').writeFileSync('made.txt','x')"` } }] },
    { calls: [{ name: "done", args: { summary: "ok" } }] },
  ]);
  const results: string[] = [];
  const r = await run({
    llm: new Llm({ baseUrl: "http://fake/v1", model: "m", fetch: model.fetch }),
    task: "t",
    cwd: w.cwd,
    edit: wholeFile,
    snapshot,
    notesFile,
    onEvent: (e) => e.type === "tool" && results.push(e.result),
  });
  assert.equal(r.status, "done");
  assert.match(results[2], /^error: .*escape\.txt is outside the working directory/);
  assert.equal(existsSync(join(w.root, "escape.txt")), false);
  assert.deepEqual(snapshot.paths, ["a.txt"]);
  assert.deepEqual(snapshot.shell, ["made.txt"]);
  const shown = reviewLines(snapshot).join("\n");
  assert.match(shown, /a\.txt \(\+1 −1\)/);
  assert.match(shown, /- two\n {4}\+ TWO/);
  assert.match(shown, /changed by shell commands, not undone by a rollback: made\.txt/);
  snapshot.rollback();
  assert.equal(w.text("a.txt"), "one\r\ntwo\r\n");
  assert.equal(existsSync(join(w.cwd, "made.txt")), true);
  assert.equal(readFileSync(notesFile, "utf8"), "plan\n");
});

test("diff: hunks with line numbers, new and binary files, line endings only", () => {
  const b = (s: string) => Buffer.from(s);
  const long = Array.from({ length: 30 }, (_, i) => `l${i + 1}`);
  const next = long.with(1, "X").with(24, "Y");
  const d = diffFile({ path: "f", before: b(long.join("\n")), after: b(next.join("\n")) });
  assert.deepEqual([d.added, d.removed], [2, 2]);
  assert.deepEqual(d.lines.filter((l) => l.kind !== " ").map((l) => l.kind + l.text), ["@line 1", "-l2", "+X", "@line 22", "-l25", "+Y"]);
  assert.deepEqual(diffFile({ path: "f", before: null, after: b("a\nb\n") }).lines.map((l) => l.kind + l.text), ["@line 1", "+a", "+b"]);
  assert.equal(diffFile({ path: "f", before: b("a\0"), after: b("b\0") }).lines[0].text, "binary file");
  assert.match(diffFile({ path: "f", before: b("a\r\n"), after: b("a\n") }).lines[0].text, /only line endings/);
});
