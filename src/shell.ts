// Runs one shell command with a time limit and returns its exit code and combined output. A command
// that runs too long, or a run that is interrupted, kills the whole process tree, so a stuck server
// cannot hold the run.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

export type Ran = { exit: number | null; output: string; timedOut: boolean; ms: number };

/** Git's folder on Windows. Models write bash, so commands run in Git's. `bash` from PATH can be WSL. */
function gitDir(env = process.env): string | undefined {
  const onPath = (env.PATH ?? env.Path ?? "").split(delimiter).filter((d) => /[\\/]Git[\\/]cmd[\\/]?$/i.test(d)).map((d) => join(d, ".."));
  const usual = [env.ProgramFiles && join(env.ProgramFiles, "Git"), env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs", "Git")];
  return [...onPath, ...usual].find((d) => d && existsSync(join(d, "usr", "bin", "bash.exe"))) || undefined;
}

const git = process.platform === "win32" ? gitDir() : undefined;
const shell = git ? join(git, "usr", "bin", "bash.exe") : process.platform === "win32" ? true : existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
// The real bash.exe, not the launcher in bin/, so its pid is known. The launcher would have set this PATH.
const env = git ? { ...process.env, PATH: [join(git, "mingw64", "bin"), join(git, "usr", "bin"), process.env.PATH].join(delimiter) } : process.env;

// Git Bash starts programs in a way that can take them out of the Windows process tree, where taskkill /T
// misses them. They stay in its own process group: this prints the Windows pid of everything in the group.
// Bash must still be there to look up, so commands get an exit trap: without one, bash becomes the last program.
const GROUP = `for p in /proc/[0-9]*; do [ "$(<$p/winpid)" = "$0" ] && g=$(<$p/pgid); done 2>/dev/null
[ -n "$g" ] && for p in /proc/[0-9]*; do [ "$(<$p/pgid)" = "$g" ] && echo "$(<$p/winpid)"; done 2>/dev/null`;

function killTree(pid: number) {
  const taskkill = (pids: string[]) => spawn("taskkill", ["/T", "/F", ...pids.flatMap((p) => ["/pid", p])], { windowsHide: true });
  if (!git) return taskkill([String(pid)]);
  execFile(shell as string, ["-c", GROUP, String(pid)], { env, timeout: 5000, windowsHide: true }, (_e, out) => taskkill([String(pid), ...(out.match(/\d+/g) ?? [])]));
}

/** True on Windows without Git: commands run in cmd.exe, and the prompt says so. */
export const isCmd = shell === true;
const PIPE_GRACE_MS = 300; // after the shell exits, how long to wait for output still in the pipes

export function runCommand(command: string, cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<Ran> {
  const t0 = performance.now();
  return new Promise((resolve) => {
    const child = spawn(git ? `trap : EXIT\n${command}` : command, { cwd, shell, env, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let output = "";
    let timedOut = false;
    let done = false;
    // setEncoding keeps a decoder per stream, so a character split across two chunks stays whole.
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    const add = (s: string) => {
      if (output.length < 2_000_000) output += s; // enough for any tail we show
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const kill = () => {
      if (process.platform === "win32") killTree(child.pid!);
      else {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {}
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    signal?.addEventListener("abort", kill, { once: true });
    const finish = (exit: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
      resolve({ exit, output, timedOut, ms: Math.round(performance.now() - t0) });
    };
    child.on("error", (e) => {
      output += String(e);
      finish(null);
    });
    child.on("close", (code) => finish(code));
    // A background process started by the command (a server with `&`) inherits the pipes and keeps
    // them open, so "close" may never come. The shell's own exit is the end of the command.
    child.on("exit", (code) =>
      setTimeout(() => {
        if (done) return;
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code);
      }, PIPE_GRACE_MS),
    );
    if (signal?.aborted) kill();
  });
}

/** Keeps the start and, mostly, the end of long output: errors and test summaries come last. */
export function clip(text: string, max = 12_000): string {
  if (text.length <= max) return text;
  const head = Math.floor(max / 3);
  return `${text.slice(0, head)}\n[... ${text.length - max} characters cut ...]\n${text.slice(text.length - (max - head))}`;
}
