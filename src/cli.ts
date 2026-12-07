// Command line. `tern "task"` runs one task; `tern` alone opens an interactive session.
//   tern key [provider]      save an API key (typed hidden) or list which keys are set
//   tern models              list the models the provider serves
//   tern use <provider> [m]  set the default provider and model
//   tern rollback            undo the edits of the last run in this folder
//   tern report              past runs, and totals for each model
//   tern doctor              what is set up; --live tests one provider
// Every run writes trajectory.jsonl, messages.json, claims.jsonl and result.json under --log-dir.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface, type Interface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { run, type RunResult } from "./agent.ts";
import { doctorLines, liveCheck } from "./doctor.ts";
import { STRATEGIES } from "./edit/strategy.ts";
import { Llm, type Message } from "./llm.ts";
import { defaultSapwood, hasSapwood, recallSapwood, reportSapwood } from "./memory.ts";
import type { Choice } from "./orchestrator/sessions.ts";
import { repoRoot } from "./orchestrator/worktree.ts";
import { configPath, findProvider, isLocal, keyFor, listModels, loadConfig, mask, PROVIDERS, saveConfig } from "./providers.ts";
import { pastRuns, reportLines, runsHome } from "./report.ts";
import { runLog } from "./runlog.ts";
import { Snapshot } from "./snapshot.ts";
import { reviewLines, rollbackLines, Ui } from "./ui.ts";
import { serve } from "./serve.ts";
import { controlCenter } from "./tui/app.ts";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version as string;

const USAGE = `Usage: tern [options] ["task"]      (from the repo: npm run tern -- ...)

With a task, Tern works on it and exits. Without one, in a git repo, it opens the control center:
several sessions at once, each in its own worktree.

  --provider <id>    ${PROVIDERS.map((p) => p.id).join(", ")} (default: your saved choice, else local)
  --model <id>       model at that provider (or TERN_MODEL); local servers report their own
  --base-url <url>   any other OpenAI-compatible endpoint
  --memory <m>       sapwood: memory shared with your other agents (default when installed); off
                     (or TERN_MEMORY). Notes go to whichever model you use
  --edit <m>         how the model edits files: replace (default), whole or anchor
  --check <cmd>      command that must exit 0 before done is accepted (repeatable)
  --protect <path>   file or directory the agent may not change (repeatable)
  --max-turns <n>    default 50
  --time-limit <s>   seconds: notes at 75% and 90%, stop at 100%
  --token-limit <n>  tokens for the whole run, same notes and stop
  --context-limit <n> past 70%, old tool outputs are trimmed and the agent's notes shown again
  --no-self-check    with no --check, accept done even if nothing ran since the last edit
  --yes              do not ask: run risky commands, and keep the edits at the end
  --task-file <path> read the task from a file
  --cwd <dir>        working directory (default: current)
  --log-dir <dir>    where run logs go (default ~/.tern/runs/<time>)
  --record <file>    also save the session as an asciicast, for demos

  tern chat                 one conversation, working in this folder directly
  tern serve                the control center as JSON lines on stdin and stdout, for other programs
  tern key [provider]       save an API key, typed hidden (or list which are set)
  tern models               list the models your provider serves
  tern use <provider> [m]   make a provider and model the default
  tern rollback             undo the edits of the last run in this folder
  tern report               past runs, and totals for each model
  tern doctor [--live]      what is set up; --live sends one provider 3 small requests

Keys come from TERN_API_KEY, the provider's own variable (OPENROUTER_API_KEY, GROQ_API_KEY,
GEMINI_API_KEY, NVIDIA_API_KEY, DEEPSEEK_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY), or ${configPath()}. Local servers need none.`;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    provider: { type: "string" },
    model: { type: "string" },
    "base-url": { type: "string" },
    memory: { type: "string" },
    edit: { type: "string", default: "replace" },
    check: { type: "string", multiple: true },
    protect: { type: "string", multiple: true },
    "max-turns": { type: "string" },
    "time-limit": { type: "string" },
    "token-limit": { type: "string" },
    "context-limit": { type: "string" },
    "no-self-check": { type: "boolean" },
    yes: { type: "boolean", short: "y" },
    live: { type: "boolean" },
    "task-file": { type: "string" },
    cwd: { type: "string" },
    "log-dir": { type: "string" },
    record: { type: "string" },
    help: { type: "boolean", short: "h" },
    version: { type: "boolean" },
  },
});
if (v.help) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}
if (v.version) {
  process.stdout.write(`tern ${VERSION}\n`);
  process.exit(0);
}

const config = loadConfig();

// ------------------------------------------------------------------ key, use, models

async function readHidden(prompt: string): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) return readFileSync(0, "utf8").trim(); // piped: `echo $KEY | tern key groq`
  process.stderr.write(prompt);
  input.setRawMode(true);
  input.resume();
  let key = "";
  return new Promise((done) => {
    const onData = (b: Buffer) => {
      for (const ch of b.toString("utf8")) {
        if (ch === "\r" || ch === "\n") {
          input.setRawMode(false);
          input.pause();
          input.off("data", onData);
          process.stderr.write("\n");
          return done(key.trim());
        }
        if (ch === "\u0003") process.exit(130);
        if (ch === "\u007f" || ch === "\b") {
          if (key) (key = key.slice(0, -1)), process.stderr.write("\b \b");
        } else (key += ch), process.stderr.write("*");
      }
    };
    input.on("data", onData);
  });
}

if (positionals[0] === "key") {
  const id = positionals[1];
  if (!id) {
    for (const p of PROVIDERS) {
      const k = keyFor(p, config);
      process.stdout.write(`${p.id.padEnd(11)} ${p.keyEnv.length ? (k ? mask(k) : "not set") : "no key needed"}${p.keysAt && !k ? `   get one: ${p.keysAt}` : ""}\n`);
    }
    process.exit(0);
  }
  const p = findProvider(id) ?? fail(`Unknown provider "${id}". One of: ${PROVIDERS.map((x) => x.id).join(", ")}.`);
  if (!p.keyEnv.length) fail(`${p.name} needs no key.`);
  const key = await readHidden(`${p.name} API key${p.keysAt ? ` (from ${p.keysAt})` : ""}: `);
  if (!key) fail("No key entered; nothing saved.");
  saveConfig({ ...config, keys: { ...config.keys, [p.id]: key } });
  process.stdout.write(`Saved ${mask(key)} for ${p.name} in ${configPath()}.\n`);
  process.exit(0);
}

if (positionals[0] === "use") {
  const p = findProvider(positionals[1] ?? "") ?? fail(`Usage: tern use <provider> [model]. Providers: ${PROVIDERS.map((x) => x.id).join(", ")}.`);
  saveConfig({ ...config, provider: p.id, model: positionals[2] ?? (p.id === config.provider ? config.model : undefined) });
  process.stdout.write(`Default: ${p.name}${positionals[2] ? `, ${positionals[2]}` : ""}.\n`);
  process.exit(0);
}

if (positionals[0] === "rollback" && positionals.length === 1) {
  const [last] = Snapshot.list(resolve(v.cwd ?? "."));
  if (!last) fail("Nothing to roll back in this folder.");
  const r = last.rollback();
  process.stdout.write(`${rollbackLines(r).join("\n")}\n`);
  process.exit(r.skipped.length ? 1 : 0);
}

if (positionals[0] === "report" && positionals.length === 1) {
  process.stdout.write(`${reportLines(pastRuns()).join("\n")}\n`);
  process.exit(0);
}

const doctor = positionals[0] === "doctor" && positionals.length === 1;
if (doctor && !v.live) {
  process.stdout.write(`${(await doctorLines(config)).join("\n")}\n`);
  process.exit(0);
}

// ------------------------------------------------------------------ where the model is

const provider = findProvider(v.provider ?? (v["base-url"] ? "" : config.provider ?? "local"));
if (v.provider && !provider) fail(`Unknown provider "${v.provider}". One of: ${PROVIDERS.map((x) => x.id).join(", ")}.`);
const baseUrl = v["base-url"] ?? process.env.TERN_BASE_URL ?? provider!.baseUrl;
const apiKey = provider ? keyFor(provider, config) : process.env.TERN_API_KEY;
const where = provider?.name ?? baseUrl;

if (positionals[0] === "models") {
  try {
    for (const m of await listModels(baseUrl, apiKey, provider?.api)) process.stdout.write(`${m}\n`);
  } catch (e) {
    fail(`Could not list models at ${where}: ${(e as Error).message}`);
  }
  process.exit(0);
}

const chat = positionals.length === 1 && positionals[0] === "chat";
const serving = positionals.length === 1 && positionals[0] === "serve";
const fromFile = v["task-file"] ? readFileSync(v["task-file"], "utf8") : chat || serving ? "" : positionals.join(" ");
const interactive = !fromFile.trim() && process.stdin.isTTY && process.stderr.isTTY;
if (!fromFile.trim() && !interactive && !serving) fail(`No task given.\n\n${USAGE}`);
if (!apiKey && !isLocal(baseUrl) && !serving) fail(`No API key for ${where}: set ${provider?.keyEnv[0] ?? "TERN_API_KEY"} or run \`tern key ${provider?.id ?? "<provider>"}\`.`);

let model = v.model ?? process.env.TERN_MODEL ?? (provider && provider.id === config.provider ? config.model : undefined);
if (!model && isLocal(baseUrl)) model = (await listModels(baseUrl).catch(() => []))[0];
if (!model && serving) model = ""; // each task names its own
if (model === undefined) fail(`No model given: pass --model or set TERN_MODEL${isLocal(baseUrl) ? `, or start the local server at ${baseUrl}` : ""}.\n\n${USAGE}`);

if (doctor) {
  const steps = await liveCheck(new Llm({ baseUrl, model, apiKey, api: provider?.api, replayReasoning: provider?.replayReasoning, maxTokens: 2000 }));
  for (const s of steps) process.stdout.write(`${s.ok ? "ok    " : "FAILED"} ${s.name}: ${s.detail}\n`);
  const ok = steps.length === 3 && steps.every((s) => s.ok);
  if (ok && provider && !v["base-url"]) saveConfig({ ...config, verified: { ...config.verified, [provider.id]: { model, at: new Date().toISOString() } } });
  process.exit(ok ? 0 : 1);
}

const positive = (flag: string, value?: string) => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!(n > 0)) fail(`${flag} must be a positive number, got "${value}".`);
  return n;
};
const maxTurns = positive("--max-turns", v["max-turns"]);
const timeLimitMs = v["time-limit"] !== undefined ? positive("--time-limit", v["time-limit"])! * 1000 : undefined;
const tokenLimit = positive("--token-limit", v["token-limit"]);
const contextLimit = positive("--context-limit", v["context-limit"]) ?? provider?.contextLimit;
const memory = v.memory ?? (process.env.TERN_MEMORY || (hasSapwood() ? "sapwood" : "off"));
if (!["sapwood", "off"].includes(memory)) fail(`--memory is sapwood or off, got "${memory}".`);
if (v.memory === "sapwood" && !hasSapwood()) fail("Sapwood is not installed: see https://github.com/SanyamWadhwa07/sapwood.");
if (!Object.hasOwn(STRATEGIES, v.edit)) fail(`--edit is ${Object.keys(STRATEGIES).join(", ")}, got "${v.edit}".`);
const edit = STRATEGIES[v.edit as keyof typeof STRATEGIES];
let memoryOn = memory === "sapwood";
const sessionId = randomUUID(); // one Sapwood session for the whole conversation
const cwd = resolve(v.cwd ?? ".");
const ui = new Ui(process.stderr, { record: v.record });
const llm = new Llm({ baseUrl, model, apiKey, api: provider?.api, replayReasoning: provider?.replayReasoning });
process.env.SAPWOOD_HARNESS = "tern"; // notes the agent saves through bash are attributed to tern

// ------------------------------------------------------------------ several sessions

const root = serving || (interactive && !chat) ? await repoRoot(cwd) : undefined;
if (serving && !root) fail(`${cwd} is not a git repo with a commit.`);
if (root) {
  const here = { provider: provider?.id, baseUrl, model };
  const center = {
    root,
    version: VERSION,
    choice: here,
    // "groq/openai/gpt-oss-120b" names a provider and its model; any other text is a model of the current one.
    pick(spec: string): Choice {
      const p = findProvider(spec.split("/")[0]);
      if (!p) return { ...here, model: spec };
      if (!keyFor(p, config) && !isLocal(p.baseUrl)) throw new Error(`No API key for ${p.name}. Quit and run: tern key ${p.id}`);
      const m = spec.slice(p.id.length + 1);
      if (!m) throw new Error(`Name a model too, like @${p.id}/<model>. tern models --provider ${p.id} lists them.`);
      return { provider: p.id, baseUrl: p.baseUrl, model: m };
    },
    connect(c: Choice) {
      const p = c.provider ? findProvider(c.provider) : undefined;
      return {
        llm: { baseUrl: c.baseUrl, model: c.model, apiKey: p ? keyFor(p, config) : process.env.TERN_API_KEY, api: p?.api, replayReasoning: p?.replayReasoning },
        contextLimit: positive("--context-limit", v["context-limit"]) ?? p?.contextLimit,
      };
    },
    run: { checks: v.check, protect: v.protect, maxTurns, timeLimitMs, tokenLimit, edit, selfCheck: !v["no-self-check"] },
    confirm: !v.yes,
    recall: memoryOn ? (task: string, dir: string, first: boolean) => recallSapwood(defaultSapwood(), task, dir, sessionId, first) : undefined,
  };
  await (serving ? serve({ ...center, config }) : controlCenter({ ...center, theme: config.theme, saveTheme: (theme) => saveConfig({ ...loadConfig(), theme }) })).catch((e: Error) => fail(e.message));
  process.exit(0);
}

// ------------------------------------------------------------------ one task

let active: AbortController | undefined;
let rl: Interface | undefined; // set in an interactive session
process.on("SIGINT", () => {
  if (active) active.abort(new Error("interrupted"));
  else process.exit(130);
});

async function runTask(task: string, history: Message[]): Promise<RunResult> {
  const logDir = resolve(v["log-dir"] ?? join(runsHome(), new Date().toISOString().replace(/[:.]/g, "-")));
  const runId = randomUUID();
  const log = runLog(logDir, {
    runId,
    ternVersion: VERSION,
    model: model!,
    baseUrl,
    cwd,
    checks: v.check ?? [],
    protect: v.protect ?? [],
    maxTurns,
    timeLimitMs,
    tokenLimit,
    contextLimit,
    startedAt: new Date().toISOString(),
    task,
  });
  const snapshot = Snapshot.start(cwd);
  const reports: Promise<void>[] = [];
  active = new AbortController();
  const t0 = performance.now();
  ui.busy("thinking");
  const result = await run({
    llm,
    task,
    cwd,
    history,
    checks: v.check ?? [],
    protect: v.protect ?? [],
    snapshot,
    edit,
    maxTurns,
    timeLimitMs,
    tokenLimit,
    contextLimit,
    notesFile: join(logDir, "notes.md"),
    selfCheck: !v["no-self-check"],
    confirm: v.yes ? undefined : confirmCommand,
    recall: memoryOn ? () => recallSapwood(defaultSapwood(), task, cwd, sessionId, !history.length) : undefined,
    claimsFile: join(logDir, "claims.jsonl"),
    onText: (d) => ui.text(d),
    onEvent: (e) => {
      log.event(e);
      ui.event(e);
      if (memoryOn && e.type === "tool" && e.name === "bash") reports.push(reportSapwood(defaultSapwood(), String((e.args as { command?: string }).command), e.result, cwd, sessionId));
      if (e.type === "reply" || e.type === "tool" || e.type === "claim") ui.busy("thinking");
      if (e.type === "end") ui.idle();
    },
    signal: active.signal,
  });
  active = undefined;
  await Promise.all(reports);
  log.finish(result);
  ui.summary(result, performance.now() - t0, logDir);
  log.outcome(await review(snapshot, result));
  return result;
}

const canAsk = !v.yes && process.stdin.isTTY && process.stderr.isTTY;

async function ask(question: string, signal?: AbortSignal): Promise<string> {
  const prompt = rl ?? createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  // In an interactive session readline already handles Ctrl+C. Here it stops the run, or leaves if it is over.
  if (prompt !== rl) prompt.on("SIGINT", () => process.emit("SIGINT"));
  const answer = await prompt.question(ui.c.amber(question), { signal }).catch(() => "");
  if (prompt !== rl) prompt.close();
  return answer;
}

/** With nobody to ask, a risky command does not run. */
async function confirmCommand(command: string, why: string): Promise<boolean> {
  ui.idle();
  if (!canAsk) return ui.line(ui.c.amber(`  ! Not run, because it ${why} (--yes allows it): ${command}`)), false;
  ui.line(ui.c.amber(`  ! This command ${why}: ${command}`));
  const yes = /^\s*y/i.test(await ask("  Run it? [y/N] ", active?.signal));
  if (yes) ui.busy("running");
  return yes;
}

/** Edits are already in place. Shows them as one diff and asks whether to keep them. */
async function review(snapshot: Snapshot, result: RunResult): Promise<"kept" | "rolled_back" | "no_edits"> {
  const lines = reviewLines(snapshot, ui.c);
  if (lines.length) ui.line();
  for (const l of lines) ui.line(l);
  const edited = snapshot.changes().length > 0;
  if (!edited || !canAsk) {
    snapshot.keep();
    if (edited) ui.line(ui.c.dim("  Edits kept. Undo them with: tern rollback"));
    return edited ? "kept" : "no_edits";
  }
  const answer = await ask("  Keep these edits? [Y/n] "); // Ctrl+C leaves them undecided: the next run here says so
  if (!/^\s*n/i.test(answer)) return snapshot.keep(), "kept";
  for (const l of rollbackLines(snapshot.rollback(), ui.c)) ui.line(l);
  result.messages.push({ role: "user", content: "The user rolled back all of your edits from this task." });
  return "rolled_back";
}

const unfinished = Snapshot.list(cwd).find((s) => s.interrupted);
if (unfinished) {
  ui.line(ui.c.amber(`  An earlier run here was interrupted after editing ${unfinished.paths.join(", ")}. Undo it with: tern rollback`));
  unfinished.keep(); // say it once; it can still be rolled back
}

if (!interactive) {
  const r = await runTask(fromFile, []);
  process.exit(r.status === "done" ? 0 : 1);
}

// ------------------------------------------------------------------ interactive session

ui.banner({ version: VERSION, model, provider: where, memory: memoryOn, cwd });
ui.line(ui.c.dim("  Describe a task. /help for commands, Ctrl+C stops a run, /exit leaves."));
rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
rl.on("SIGINT", () => (active ? active.abort(new Error("interrupted")) : rl!.close())); // readline takes Ctrl+C itself
process.stdin.on("keypress", (_s: string, key?: { name?: string }) => {
  if (key?.name === "escape" && active) active.abort(new Error("interrupted"));
});
ui.hint = "esc to interrupt";
let history: Message[] = [];
for (;;) {
  ui.line();
  let input: string;
  try {
    input = (await rl.question(ui.c.amber("❯ "))).trim();
  } catch {
    break; // Ctrl+D or Ctrl+C at the prompt
  }
  if (!input) continue;
  if (input.startsWith("/")) {
    const [cmd, arg] = input.slice(1).split(/\s+/, 2);
    if (cmd === "exit" || cmd === "quit") break;
    else if (cmd === "clear") (history = []), ui.line(ui.c.dim("  Conversation cleared."));
    else if (cmd === "memory") (memoryOn = arg !== "off"), ui.line(ui.c.dim(`  Memory ${memoryOn ? "on (Sapwood)" : "off"}.`));
    else if (cmd === "model" && arg) (model = arg), (llm.config.model = arg), ui.line(ui.c.dim(`  Model: ${arg}.`));
    else ui.line(ui.c.dim("  /model <id>   /memory on|off   /clear   /exit"));
    continue;
  }
  const r = await runTask(input, history);
  history = r.messages.slice(1);
}
rl.close();
process.exit(0);
