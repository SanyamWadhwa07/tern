// Sessions: agents that run side by side, each in its own worktree, with one record on disk each.
// A queue decides who runs. Models on this machine take turns, because there is one GPU. So do sessions
// on the same Groq model, because they share one small allowance per minute and a second one would only
// wait. Other providers run up to 3 at once.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run, type RunEvent, type RunOptions, type RunResult } from "../agent.ts";
import { Llm, type LlmConfig, type Message } from "../llm.ts";
import { isLocal } from "../providers.ts";
import { runLog } from "../runlog.ts";
import { Snapshot, writeAtomic } from "../snapshot.ts";
import { acceptWorktree, createWorktree, removeWorktree, uncommitted, worktreeDiff, worktreeStat, type Worktree } from "./worktree.ts";

export type SessionState = "queued" | "running" | "paused" | "needs you" | "done" | "failed";
export type Choice = { provider?: string; baseUrl: string; model: string };

/** What is saved for each session. */
export type Saved = {
  id: string;
  created: string;
  root: string;
  parent?: string; // the lead session, for a subagent
  title: string;
  task: string;
  choice: Choice;
  state: SessionState;
  worktree?: Worktree;
  next: string; // what to tell the agent when it runs next
  note?: string; // why it stopped, or what to know
  ms: number;
  tokens: number;
  added: number;
  removed: number;
  logs: string[]; // one run log folder per run
};
export type Session = Saved & {
  events: RunEvent[];
  doing?: string;
  startedAt?: number;
  retry?: NodeJS.Timeout; // set while it waits for a rate limit to clear
  ask?: { command: string; why: string; answer: (yes: boolean) => void };
};

export type SessionsOptions = {
  root: string;
  home: string; // where the records are kept
  runsHome: string;
  version: string;
  connect: (c: Choice) => { llm: LlmConfig; contextLimit?: number }; // adds the key
  run?: Pick<RunOptions, "checks" | "protect" | "maxTurns" | "timeLimitMs" | "tokenLimit" | "edit" | "selfCheck">;
  confirm?: boolean; // ask before risky commands, default true
  recall?: (task: string, cwd: string, first: boolean) => Promise<string>;
  onChange?: () => void;
};

const INTERRUPTED = "\n\nAn earlier attempt at this was interrupted. Its changes are in the working directory: look at git status and git diff first.";

const lane = (c: Choice): { key: string; size: number } =>
  isLocal(c.baseUrl) ? { key: "gpu", size: 1 } : c.provider === "groq" ? { key: `groq/${c.model}`, size: 1 } : { key: c.baseUrl, size: 3 };

const CONTINUE = "Continue with the task.";

export class Sessions {
  readonly list: Session[] = [];
  readonly limits = new Map<string, string>(); // what each provider last said is left
  private o: SessionsOptions;
  private running = new Map<string, { stop: AbortController; ended: Promise<void> }>();

  constructor(o: SessionsOptions) {
    this.o = o;
    if (!existsSync(o.home)) return;
    for (const file of readdirSync(o.home).filter((f) => f.endsWith(".json"))) {
      const saved = JSON.parse(readFileSync(join(o.home, file), "utf8")) as Saved;
      if (saved.root !== o.root) continue;
      // Nothing runs while Tern is closed, so "running" here means it was killed.
      const s: Session = { ...saved, events: saved.logs.flatMap(readEvents) };
      if (s.state === "running" || s.state === "queued") (s.state = "paused"), (s.note = "Tern was closed while this ran.");
      this.list.push(s);
    }
    this.list.sort((a, b) => (a.created < b.created ? -1 : 1));
  }

  isLocal = (s: Session) => isLocal(s.choice.baseUrl);

  get gpuBusy() {
    return this.list.some((s) => this.running.has(s.id) && this.isLocal(s));
  }

  /** As the screen lists them: each lead session, then its subagents. */
  ordered(): Session[] {
    return this.list.filter((s) => !s.parent).flatMap((s) => [s, ...this.list.filter((x) => x.parent === s.id)]);
  }

  find(id: string): Session {
    return this.list.find((s) => s.id === id)!;
  }

  seconds(s: Session): number {
    return (s.ms + (s.startedAt ? Date.now() - s.startedAt : 0)) / 1000;
  }

  start(task: string, choice: Choice): Session {
    const title = task.trim().split("\n")[0].slice(0, 72);
    const words = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 28).replace(/^-+|-+$/g, "") || "task";
    const id = `${words}-${randomBytes(2).toString("hex")}`;
    const s: Session = { id, created: new Date().toISOString(), root: this.o.root, title, task, choice, state: "queued", next: task, ms: 0, tokens: 0, added: 0, removed: 0, logs: [], events: [] };
    this.list.push(s);
    this.save(s);
    this.pump();
    return s;
  }

  /** Tells a stopped session to go on, with a message or just from where it was. */
  resume(s: Session, message?: string) {
    if (s.state === "running" || s.state === "queued" || !this.canResume(s)) return;
    clearTimeout(s.retry);
    s.retry = undefined;
    s.next = message ?? (s.logs.length ? CONTINUE : s.next);
    s.note = undefined;
    s.state = "queued";
    this.save(s);
    this.pump();
  }

  /** Accepted work is on your branch and its worktree is gone, so that session is over. */
  canResume(s: Session) {
    return Boolean(s.worktree) || !s.logs.length;
  }

  async pause(s: Session) {
    if (s.retry) s.note = `Stopped at the rate limit for ${s.choice.model}.`;
    if (s.state === "queued" || s.retry) {
      clearTimeout(s.retry);
      s.retry = undefined;
      s.state = "paused";
      this.save(s);
    }
    const r = this.running.get(s.id);
    r?.stop.abort(new Error("paused"));
    await r?.ended;
  }

  async accept(s: Session, message = suggestedMessage(s)) {
    if (this.running.has(s.id)) throw new Error("This session is still running.");
    if (!s.worktree) throw new Error("This session has no changes to accept.");
    await this.pause(s); // it may be waiting for a rate limit
    await acceptWorktree(s.root, s.worktree, message);
    await this.cleanUp(s);
    s.state = "done";
    s.note = "Accepted: its work is on your branch as one commit.";
    this.save(s);
  }

  /** Removes a session and its worktree. Returns where its changes were saved, if it had any. */
  async discard(s: Session): Promise<string | undefined> {
    await this.pause(s);
    let patch: string | undefined;
    if (s.worktree && existsSync(s.worktree.dir)) {
      const diff = await worktreeDiff(s.worktree);
      if (diff) writeFileSync((patch = join(this.o.home, `${s.id}.patch`)), diff);
    }
    await this.cleanUp(s);
    this.list.splice(this.list.indexOf(s), 1);
    rmSync(this.file(s), { force: true });
    this.o.onChange?.();
    return patch;
  }

  diff = (s: Session): Promise<string> => (s.worktree ? worktreeDiff(s.worktree) : Promise.resolve(""));

  /** Pauses everything, so it can go on the next time Tern opens. */
  async close() {
    await Promise.all(this.list.filter((s) => s.state === "queued" || s.retry || this.running.has(s.id)).map((s) => this.pause(s)));
  }

  private async cleanUp(s: Session) {
    if (s.worktree) await removeWorktree(s.root, s.worktree);
    s.worktree = undefined;
  }

  private file = (s: Session) => join(this.o.home, `${s.id}.json`);

  private save(s: Session) {
    const { events, doing, startedAt, ask, retry, ...saved } = s;
    mkdirSync(this.o.home, { recursive: true });
    writeAtomic(this.file(s), JSON.stringify(saved, null, 2));
    this.o.onChange?.();
  }

  private pump() {
    for (const s of this.list) {
      if (s.state !== "queued") continue;
      const { key, size } = lane(s.choice);
      if (this.list.filter((x) => this.running.has(x.id) && lane(x.choice).key === key).length >= size) continue;
      const stop = new AbortController();
      s.state = "running";
      s.startedAt = Date.now();
      const ended = this.work(s, stop.signal)
        .catch((e: Error) => ((s.state = "failed"), (s.note = e.message)))
        .then(() => {
          s.ms += Date.now() - s.startedAt!;
          s.startedAt = s.doing = s.ask = undefined;
          this.running.delete(s.id);
          this.save(s);
          this.pump();
        });
      this.running.set(s.id, { stop, ended });
      this.save(s);
    }
  }

  private async work(s: Session, signal: AbortSignal) {
    if (!s.worktree) {
      const left = await uncommitted(s.root);
      s.worktree = await createWorktree(s.root, s.id);
      if (left) s.note = `Started from your last commit. ${left} uncommitted file${left === 1 ? " is" : "s are"} not included.`;
      this.save(s);
    }
    const { llm, contextLimit } = this.o.connect(s.choice);
    const cwd = s.worktree.dir;
    const before = s.logs.length && s.next !== CONTINUE ? await worktreeDiff(s.worktree) : undefined; // this run answers a reply
    const history = lastMessages(s.logs.at(-1));
    const task = s.logs.length && !history ? s.task + INTERRUPTED : s.next;
    const logDir = join(this.o.runsHome, `${new Date().toISOString().replace(/[:.]/g, "-")}-${s.id}`);
    const { checks = [], protect = [], ...rest } = this.o.run ?? {};
    const log = runLog(logDir, { runId: randomUUID(), ternVersion: this.o.version, model: s.choice.model, baseUrl: s.choice.baseUrl, cwd, checks, protect, maxTurns: rest.maxTurns, timeLimitMs: rest.timeLimitMs, tokenLimit: rest.tokenLimit, contextLimit, startedAt: new Date().toISOString(), task });
    s.logs.push(logDir);
    s.doing = "thinking";
    this.save(s);
    const snapshot = Snapshot.start(cwd); // keeps edits inside the worktree
    const result = await run({
      ...rest,
      llm: new Llm({ ...llm, onHeaders: (h) => this.readLimits(s.choice, h) }),
      task,
      cwd,
      history: history ?? [],
      checks,
      protect,
      snapshot,
      contextLimit,
      notesFile: join(logDir, "notes.md"),
      claimsFile: join(logDir, "claims.jsonl"),
      recall: this.o.recall && (() => this.o.recall!(task, cwd, !history)),
      confirm: (this.o.confirm ?? true) ? (command, why) => this.ask(s, command, why, signal) : undefined,
      signal,
      onEvent: (e) => {
        log.event(e);
        if (e.type === "call") s.doing = e.name === "bash" ? `running ${String((e.args as { command?: string }).command).split("\n")[0]}` : e.name;
        else s.doing = "thinking";
        if (e.type === "reply") s.tokens += e.usage.prompt + e.usage.completion;
        if (shown(e)) s.events.push(e);
        this.o.onChange?.();
      },
    });
    log.finish(result);
    snapshot.keep();
    const stat = await worktreeStat(s.worktree);
    s.added = stat.added;
    s.removed = stat.removed;
    const unchanged = before !== undefined && before === (await worktreeDiff(s.worktree));
    // No awaits from here on: a finished state must not be seen while the session still counts as running.
    [s.state, s.note] = verdict(result, signal, stat.files, s.note);
    if (s.state === "needs you" && unchanged) s.note = "It changed nothing after your reply.";
    const wait = !signal.aborted && /^rate limit: the provider asks to wait (\d+) s/.exec(result.error ?? "");
    if (wait) {
      const ms = Number(wait[1]) * 1000 + 2000;
      const at = new Date(Date.now() + ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      s.state = "paused";
      s.note = `The rate limit for ${s.choice.model} is used up. This session continues by itself at ${at}, while Tern is open.`;
      s.retry = setTimeout(() => this.resume(s), Math.min(ms, 2 ** 31 - 1));
    }
  }

  /** A risky command waits for an answer, and the session shows as "needs you". */
  private ask(s: Session, command: string, why: string, signal: AbortSignal): Promise<boolean> {
    return new Promise((done) => {
      const answer = (yes: boolean) => {
        s.ask = undefined;
        if (s.state === "needs you") s.state = "running";
        this.o.onChange?.();
        done(yes);
      };
      signal.addEventListener("abort", () => answer(false), { once: true });
      s.ask = { command, why, answer };
      s.state = "needs you";
      this.o.onChange?.();
    });
  }

  private readLimits(c: Choice, h: Headers) {
    const [left, of] = ["remaining", "limit"].map((k) => h.get(`x-ratelimit-${k}-requests`));
    if (left && of) this.limits.set(`${c.baseUrl} ${c.model}`, `${c.model.split("/").at(-1)} ${Number(left).toLocaleString("en")} of ${Number(of).toLocaleString("en")} requests left`);
  }
}

function verdict(r: RunResult, signal: AbortSignal, files: number, note?: string): [SessionState, string | undefined] {
  if (signal.aborted) return ["paused", note];
  if (r.status === "done") return files ? ["needs you", note] : ["done", "Finished without changing any file."];
  return ["failed", r.error ?? `Stopped: ${r.status.replace("_", " ")}.`];
}

/** A commit message to start from: the task if it is short, else the first sentence of what the agent says it did. */
export function suggestedMessage(s: Session): string {
  const claim = s.events.findLast((e) => e.type === "claim" && e.claim.accepted);
  const said = claim?.type === "claim" ? claim.claim.summary.trim() : "";
  const text = (s.task.trim().length > 72 && said) || s.task.trim();
  const first = text.split(/(?<=[.!?])\s+(?=[A-Z])|\n/)[0].replace(/\.$/, "");
  return first.length <= 72 ? first : first.slice(0, 73).replace(/[\s,;:]+\S*$/, "");
}

const shown = (e: { type: string }) => ["reply", "tool", "claim", "guard"].includes(e.type);

function readEvents(logDir: string): RunEvent[] {
  try {
    const lines = readFileSync(join(logDir, "trajectory.jsonl"), "utf8").trim().split("\n");
    return lines.map((l) => JSON.parse(l)).filter(shown);
  } catch {
    return []; // the log was deleted, or cut off by a crash
  }
}

/** The conversation so far, without the system prompt, or undefined if the last run was killed. */
function lastMessages(logDir?: string): Message[] | undefined {
  try {
    return (JSON.parse(readFileSync(join(logDir!, "messages.json"), "utf8")).messages as Message[]).slice(1);
  } catch {}
}
