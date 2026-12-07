// Undo for a run's edits. Before the edit tool changes a file, the original goes to disk with a
// manifest, so a run can be rolled back when it ends, the next day, or after a crash. The rules:
//   - only files inside the workspace, with links resolved first
//   - the manifest is saved before the file is touched, and every write is a rename, never half a file
//   - a file is rolled back only if it still holds what Tern wrote, so nobody else's work is lost
//   - changes made by shell commands are reported, not undone
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { configPath } from "./providers.ts";

type Entry = {
  path: string; // relative to the workspace, with "/"
  before: string | null; // hash of the original, also its file name in the snapshot; null when Tern created the file
  wrote: string[]; // hash of everything Tern wrote there; the last one may not have landed if the run was killed
  madeDir?: string; // the topmost folder Tern created for this file
};
type Manifest = { version: 1; cwd: string; pid: number; status: "open" | "kept" | "rolled_back"; files: Entry[]; shell: string[] };

export type Change = { path: string; before: Buffer | null; after: Buffer | null };
export type Rollback = { restored: string[]; skipped: { path: string; why: string; original: string | null }[] };

const KEEP = 50; // finished snapshots kept for a late rollback

const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const bytesOf = (file: string) => (existsSync(file) ? readFileSync(file) : null);
export const snapshotHome = () => join(dirname(configPath()), "snapshots");

/** Replaces a file in one step and keeps its permissions. A reader sees the old file or the new one. */
export function writeAtomic(file: string, data: string | Buffer) {
  const temp = join(dirname(file), `.${basename(file)}.${randomBytes(4).toString("hex")}.tern`);
  try {
    writeFileSync(temp, data);
    if (existsSync(file)) chmodSync(temp, statSync(file).mode);
    for (let tries = 1; ; tries++) {
      try {
        return renameSync(temp, file);
      } catch (e) {
        // On Windows a virus scanner or editor can hold the file for a moment.
        if (tries === 5 || !["EPERM", "EBUSY", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * tries);
      }
    }
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

export const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

export class Snapshot {
  readonly dir: string;
  private m: Manifest;

  private constructor(dir: string, m: Manifest) {
    this.dir = dir;
    this.m = m;
  }

  /** A new snapshot for one run. Nothing is written to disk until the first edit. */
  static start(cwd: string, home = snapshotHome()): Snapshot {
    const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`;
    return new Snapshot(join(home, id), { version: 1, cwd: realpathSync.native(cwd), pid: process.pid, status: "open", files: [], shell: [] });
  }

  /** This workspace's snapshots that can still be rolled back, newest first. A run in progress is left out. */
  static list(cwd: string, home = snapshotHome()): Snapshot[] {
    const root = realpathSync.native(cwd);
    return Snapshot.all(home).filter((s) => s.m.cwd === root && s.m.status !== "rolled_back" && !s.running);
  }

  private static all(home: string): Snapshot[] {
    if (!existsSync(home)) return [];
    const out: Snapshot[] = [];
    for (const id of readdirSync(home).sort().reverse()) {
      try {
        out.push(new Snapshot(join(home, id), JSON.parse(readFileSync(join(home, id, "manifest.json"), "utf8"))));
      } catch {} // killed before its first manifest was saved, so it changed nothing
    }
    return out;
  }

  private get running() {
    return this.m.status === "open" && this.m.pid !== process.pid && alive(this.m.pid);
  }

  /** True when the run behind this snapshot ended without keeping or rolling back its edits. */
  get interrupted() {
    return this.m.status === "open";
  }

  get paths() {
    return this.m.files.map((f) => f.path);
  }

  /** Files that shell commands changed during the run. */
  get shell() {
    return this.m.shell;
  }

  private create() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const finished = Snapshot.all(dirname(this.dir)).filter((s) => s.m.status !== "open");
    for (const s of finished.slice(KEEP)) rmSync(s.dir, { recursive: true, force: true });
  }

  private save() {
    writeAtomic(join(this.dir, "manifest.json"), JSON.stringify(this.m, null, 2));
  }

  /** The path inside the workspace that `file` really points at, or null when it is outside. */
  private inside(file: string): string | null {
    let at = resolve(this.m.cwd, file);
    const missing: string[] = [];
    while (!existsSync(at)) {
      if (dirname(at) === at) return null;
      missing.unshift(basename(at));
      at = dirname(at);
    }
    const rel = relative(this.m.cwd, join(realpathSync.native(at), ...missing));
    return !rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel.split(sep).join("/");
  }

  /** Writes a file for the edit tool, saving the original first. Throws when it is outside the workspace. */
  write(file: string, text: string) {
    const path = this.inside(file);
    if (!path) throw new Error(`${file} is outside the working directory ${this.m.cwd}, so it was not changed.`);
    const real = join(this.m.cwd, path);
    let entry = this.m.files.find((f) => f.path === path);
    if (!entry) {
      if (!this.m.files.length) this.create();
      const original = bytesOf(real);
      entry = { path, before: original && hash(original), wrote: [] };
      if (original) writeAtomic(join(this.dir, entry.before!), original);
      else {
        let top = dirname(real);
        if (!existsSync(top)) {
          while (!existsSync(dirname(top))) top = dirname(top);
          entry.madeDir = relative(this.m.cwd, top).split(sep).join("/");
        }
      }
      this.m.files.push(entry);
    }
    const h = hash(Buffer.from(text));
    if (!entry.wrote.includes(h)) entry.wrote.push(h);
    this.save();
    mkdirSync(dirname(real), { recursive: true });
    writeAtomic(real, text);
  }

  /** Records files a shell command changed, so the final review can name them. */
  addShell(paths: string[]) {
    const fresh = paths.filter((p) => !this.m.shell.includes(p));
    if (!fresh.length) return;
    this.m.shell.push(...fresh);
    if (this.m.files.length) this.save();
  }

  /** What the run's edits add up to. Files that ended as they began are left out. */
  changes(): Change[] {
    return this.m.files
      .map((f) => ({ path: f.path, before: f.before && readFileSync(join(this.dir, f.before)), after: bytesOf(join(this.m.cwd, f.path)) }) as Change)
      .filter((c) => (c.before && c.after ? !c.before.equals(c.after) : c.before !== c.after));
  }

  keep() {
    this.m.status = "kept";
    if (this.m.files.length) this.save();
  }

  /** Puts the originals back. A file that no longer holds what Tern wrote is left alone and reported. */
  rollback(): Rollback {
    const out: Rollback = { restored: [], skipped: [] };
    for (const f of this.m.files) {
      const real = join(this.m.cwd, f.path);
      const original = f.before && join(this.dir, f.before);
      const skip = (why: string) => void out.skipped.push({ path: f.path, why, original });
      try {
        // A folder swapped for a link since the edit could point anywhere.
        if (this.inside(real) !== f.path) {
          skip("it now leads somewhere else");
          continue;
        }
        const now = bytesOf(real);
        const h = now && hash(now);
        if (h === f.before) continue; // already as it was
        if (!h || !f.wrote.includes(h)) {
          skip(h ? "changed since Tern wrote it" : "deleted since Tern wrote it");
          continue;
        }
        if (original) writeAtomic(real, readFileSync(original));
        else {
          rmSync(real);
          if (f.madeDir) this.removeEmpty(dirname(real), join(this.m.cwd, f.madeDir));
        }
        out.restored.push(f.path);
      } catch (e) {
        skip((e as Error).message);
      }
    }
    this.m.status = "rolled_back";
    if (this.m.files.length) this.save();
    return out;
  }

  private removeEmpty(dir: string, top: string) {
    for (let d = dir; ; d = dirname(d)) {
      try {
        rmdirSync(d);
      } catch {
        return; // something else lives there now
      }
      if (d === top) return;
    }
  }
}

// ------------------------------------------------------------------ what shell commands changed

const git = (cwd: string, args: string[]) =>
  new Promise<string | null>((done) => execFile("git", args, { cwd, maxBuffer: 64 << 20, windowsHide: true }, (e, out) => done(e ? null : out)));

/** Watches a git work tree for changes made by shell commands. Outside git it sees nothing. */
export class ShellWatch {
  private cwd: string;
  private base?: Promise<string | null>;

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  /** Every file that differs from the commit the run started on, with its size and time. */
  async state(): Promise<Map<string, string> | null> {
    this.base ??= git(this.cwd, ["rev-parse", "--verify", "HEAD"]);
    const base = (await this.base)?.trim();
    const lists = await Promise.all([
      base ? git(this.cwd, ["diff", "--name-only", "--relative", "--no-renames", "-z", base]) : git(this.cwd, ["ls-files", "-z"]),
      git(this.cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
    if (lists.includes(null)) return null;
    const out = new Map<string, string>();
    for (const path of lists.join("").split("\0").filter(Boolean)) {
      const s = statSync(join(this.cwd, path), { throwIfNoEntry: false });
      out.set(path, s ? `${s.size}:${s.mtimeMs}` : "gone");
    }
    return out;
  }

  static changed(a: Map<string, string> | null, b: Map<string, string> | null): string[] {
    if (!a || !b) return [];
    return [...new Set([...a.keys(), ...b.keys()])].filter((p) => a.get(p) !== b.get(p)).sort();
  }
}
