// Long-term memory through Sapwood (github.com/SanyamWadhwa07/sapwood), the Obsidian-vault memory that
// Claude Code, Codex and Antigravity share. Tern connects as one more harness, through Sapwood's own
// hook protocol: a session starts with the memory index, and each task brings the notes that match it.
// The agent searches and saves notes itself with Sapwood's commands through bash, so Tern keeps four
// tools; Sapwood is told about those commands, so it can log them and guard what was saved. On whenever
// Sapwood is installed. Memory must never break a run: any failure means a run without memory.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Sapwood = { script: string; python: string };

export const defaultSapwood = (): Sapwood => ({
  script: join(homedir(), ".sapwood", "bin", "sapwood.py"),
  python: process.env.SAPWOOD_PYTHON || (process.platform === "win32" ? "python" : "python3"),
});

export const hasSapwood = (s = defaultSapwood()) => existsSync(s.script);

/** Runs one Sapwood hook and returns the context it hands to agents, or "" if it gives none. */
function hook(s: Sapwood, event: "session-start" | "prompt" | "post-tool", payload: object, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    const child = execFile(
      s.python,
      [s.script, "hook", event, "--harness", "tern"],
      { timeout: timeoutMs, windowsHide: true, env: { ...process.env, SAPWOOD_HARNESS: "tern" } },
      (err, stdout) => {
        if (err || !stdout.trim()) return resolve("");
        try {
          resolve(String(JSON.parse(stdout).hookSpecificOutput?.additionalContext ?? ""));
        } catch {
          resolve("");
        }
      },
    );
    child.stdin?.on("error", () => {}); // a script that exits early closes stdin; that is handled above
    child.stdin?.end(JSON.stringify(payload));
  });
}

/** What Sapwood hands an agent for a task: the index, once per session, then any notes that clearly match. */
export async function recallSapwood(s: Sapwood, task: string, cwd: string, sessionId: string, first = true, timeoutMs = 30_000): Promise<string> {
  const index = first ? await hook(s, "session-start", { cwd, session_id: sessionId }, timeoutMs) : "";
  const matches = await hook(s, "prompt", { prompt: task, cwd, session_id: sessionId }, timeoutMs);
  return [index, matches].filter((t) => t.trim()).join("\n\n");
}

/** Tells Sapwood about a shell command that may have read or saved notes. Other commands are not sent. */
export async function reportSapwood(s: Sapwood, command: string, output: string, cwd: string, sessionId: string, timeoutMs = 30_000) {
  if (!/sapwood|\.md\b/i.test(command)) return;
  await hook(s, "post-tool", { tool_name: "Bash", tool_input: { command }, tool_response: output, cwd, session_id: sessionId }, timeoutMs);
}
