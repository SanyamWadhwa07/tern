// A git worktree per session, so sessions never touch your files or each other's. Worktrees live in
// .tern/worktrees inside the repo: Node looks for node_modules in parent folders, so tests run there
// without an install. Accepting a session puts its work on your branch as one commit.
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type Worktree = { dir: string; branch: string; base: string };

const git = (cwd: string, ...args: string[]) =>
  new Promise<string>((done, fail) =>
    execFile("git", args, { cwd, maxBuffer: 1 << 28, windowsHide: true }, (e, out, err) => (e ? fail(new Error((err || out || e.message).trim())) : done(out))),
  );
const has = (cwd: string, ref: string) => git(cwd, "rev-parse", "-q", "--verify", ref).then(() => true, () => false);

/** The repo's top folder, if it has a commit to start from. */
export async function repoRoot(cwd: string): Promise<string | undefined> {
  const root = await git(cwd, "rev-parse", "--show-toplevel").catch(() => "");
  return root && (await has(cwd, "HEAD")) ? resolve(root.trim()) : undefined;
}

/** Files with changes that are not committed: a new worktree does not have them. */
export const uncommitted = async (root: string) => (await git(root, "status", "--porcelain")).split("\n").filter(Boolean).length;

/** Keeps .tern/ out of git status, without touching the repo's own .gitignore. */
export async function ignoreTern(root: string): Promise<void> {
  const exclude = resolve(root, (await git(root, "rev-parse", "--git-path", "info/exclude")).trim());
  if (!existsSync(exclude) || !/^\/\.tern\/$/m.test(readFileSync(exclude, "utf8"))) {
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, "\n/.tern/\n");
  }
}

export async function createWorktree(root: string, id: string): Promise<Worktree> {
  await ignoreTern(root);
  const base = (await git(root, "rev-parse", "HEAD")).trim();
  const w = { dir: join(root, ".tern", "worktrees", id), branch: `tern/${id}`, base };
  await git(root, "worktree", "add", "-q", "-b", w.branch, w.dir, base);
  return w;
}

/** Everything the session changed since it started, committed by the agent or not. */
export async function worktreeDiff(w: Worktree): Promise<string> {
  await git(w.dir, "add", "-A");
  return git(w.dir, "diff", "--cached", "--binary", w.base);
}

export async function worktreeStat(w: Worktree): Promise<{ files: number; added: number; removed: number }> {
  await git(w.dir, "add", "-A");
  const rows = (await git(w.dir, "diff", "--cached", "--numstat", w.base)).split("\n").filter(Boolean).map((l) => l.split("\t"));
  const sum = (i: number) => rows.reduce((n, r) => n + (Number(r[i]) || 0), 0); // "-" for a binary file
  return { files: rows.length, added: sum(0), removed: sum(1) };
}

/** Puts the session's work on the branch that is checked out, as one commit. On a conflict nothing changes. */
export async function acceptWorktree(root: string, w: Worktree, message: string): Promise<void> {
  for (const ref of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD"])
    if (await has(root, ref)) throw new Error("Your repo is in the middle of a merge, rebase or cherry-pick. Finish that first.");
  await git(w.dir, "add", "-A");
  await git(w.dir, "reset", "-q", "--soft", w.base);
  await git(w.dir, "commit", "-q", "-m", message);
  const commit = (await git(w.dir, "rev-parse", "HEAD")).trim();
  try {
    await git(root, "cherry-pick", commit);
  } catch (e) {
    if (await has(root, "CHERRY_PICK_HEAD")) await git(root, "cherry-pick", "--abort");
    throw new Error(`It does not fit your branch as it is now, so nothing was changed. The work is on ${w.branch}. Git said: ${(e as Error).message.split("\n")[0]}`);
  }
}

export async function removeWorktree(root: string, w: Worktree): Promise<void> {
  // Windows can hold a folder for a moment after its last process ends.
  await git(root, "worktree", "remove", "--force", w.dir).catch(() => rmSync(w.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  await git(root, "worktree", "prune");
  await git(root, "branch", "-q", "-D", w.branch);
}
