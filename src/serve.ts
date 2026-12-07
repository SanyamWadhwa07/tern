// `tern serve`: the control center without a screen, for another program to drive. One JSON object per
// line each way: commands come in on stdin, and the state goes out on stdout whenever it changes.
// When stdin closes, every session is paused and Tern exits.
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { stripVTControlCharacters as plain } from "node:util";
import type { RunEvent } from "./agent.ts";
import { Sessions, suggestedMessage } from "./orchestrator/sessions.ts";
import { ignoreTern } from "./orchestrator/worktree.ts";
import { type Config, configPath, keyFor, listModels, PROVIDERS } from "./providers.ts";
import { runsHome } from "./report.ts";
import { lock, modelName, type AppOptions } from "./tui/app.ts";
import { THEMES } from "./tui/themes.ts";
import { failed } from "./tui/view.ts";
import { resultLines, summarize } from "./ui.ts";

type Command =
  | { do: "start"; task: string; model?: string } // model as in "@provider/model"
  | { do: "resume" | "accept"; id: string; message?: string }
  | { do: "pause" | "discard" | "diff" | "open"; id: string } // open: send this session's log too
  | { do: "answer"; id: string; yes: boolean } // to a risky command
  | { do: "models" };

/** One line of a session's log. `kind` is read, edit, bash, failed, text, done, "not done" or note. */
export type Entry = { kind: string; text: string; lines?: string[] };

export function entries(events: RunEvent[]): Entry[] {
  return events.flatMap((e): Entry[] => {
    if (e.type === "tool") return [{ kind: failed(e.result) ? "failed" : e.name, text: summarize(e.name, e.args), lines: resultLines(e.name, e.result, THEMES.glass.c).map((l) => plain(l).replace(/^ {2}└ /, "").replace(" · ", ", ")) }];
    if (e.type === "claim") return [{ kind: e.claim.accepted ? "done" : "not done", text: e.claim.summary, lines: e.claim.checks.map((k) => `${k.exit === 0 ? "passed" : "failed"}: ${k.command}`) }];
    if (e.type === "guard") return e.notes.filter((n) => !n.startsWith("Context:")).map((n) => ({ kind: "note", text: n.split("\n")[0] }));
    if (e.type !== "reply") return [];
    const text = e.raw.calls.length || !e.calls.length ? e.raw.text.trim() : "";
    return [...(text ? [{ kind: "text", text }] : []), ...e.bad.map((b) => ({ kind: "failed", text: `${b.name}: ${b.error}` }))];
  });
}

export async function serve(o: Omit<AppOptions, "theme" | "saveTheme" | "input" | "output"> & { config: Config; input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream }) {
  const output = o.output ?? process.stdout;
  const send = (m: object) => output.write(`${JSON.stringify(m)}\n`);
  await ignoreTern(o.root);
  const unlock = lock(o.root);
  let opened = "";
  let timer: NodeJS.Timeout | undefined;

  const state = () => {
    timer = undefined;
    const list = sessions.ordered().map(({ id, parent, title, task, state, choice, worktree, doing, note, ask, tokens, added, removed, events, ...s }) => ({
      id, parent, title, task, state, doing, note, tokens, added, removed,
      model: modelName(choice),
      branch: worktree?.branch,
      seconds: Math.round((s.ms + (s.startedAt ? Date.now() - s.startedAt : 0)) / 1000),
      ask: ask && { command: ask.command, why: ask.why },
      path: entries(events).flatMap((e) => (["read", "edit", "bash", "failed"].includes(e.kind) ? e.kind[0] : [])).join(""),
      suggested: suggestedMessage({ ...s, id, title, task, state, choice, tokens, added, removed, events }),
    }));
    send({ type: "state", root: o.root, sessions: list, limits: [...sessions.limits.values()] });
    const s = sessions.find(opened);
    if (s) send({ type: "log", id: s.id, entries: entries(s.events).slice(-300) });
  };
  const change = () => (timer ??= setTimeout(state, 150));
  const sessions = new Sessions({ ...o, home: join(dirname(configPath()), "sessions"), runsHome: runsHome(), onChange: change });

  async function act(c: Command) {
    if (c.do === "start") {
      const choice = c.model ? o.pick(c.model) : o.choice;
      if (!choice.model) throw new Error("Name a model for this task.");
      opened = sessions.start(c.task, choice).id;
      return;
    }
    if (c.do === "models") {
      const ready = PROVIDERS.map(async (p) => {
        const key = keyFor(p, o.config);
        const models = p.keyEnv.length && !key ? [] : await listModels(p.baseUrl, key, p.api).catch(() => []);
        return { id: p.id, name: p.name.split(" (")[0], models };
      });
      return void send({ type: "models", providers: (await Promise.all(ready)).filter((p) => p.models.length) });
    }
    const s = sessions.find(c.id);
    if (!s) throw new Error(`There is no session ${c.id}.`);
    if (c.do === "open") opened = s.id;
    if (c.do === "resume") sessions.resume(s, c.message);
    if (c.do === "pause") await sessions.pause(s);
    if (c.do === "answer") s.ask?.answer(c.yes);
    if (c.do === "diff") send({ type: "diff", id: s.id, text: await sessions.diff(s) });
    if (c.do === "accept") await sessions.accept(s, c.message);
    if (c.do === "discard") {
      const patch = await sessions.discard(s);
      if (patch) send({ type: "saved", patch });
    }
  }

  state();
  const pending = new Set<Promise<void>>();
  for await (const line of createInterface({ input: o.input ?? process.stdin })) {
    if (!line.trim()) continue;
    const p: Promise<void> = (async () => act(JSON.parse(line)))()
      .catch((e: Error) => void send({ type: "error", text: e.message }))
      .finally(() => (pending.delete(p), change()));
    pending.add(p);
  }
  await Promise.all(pending);
  await sessions.close();
  clearTimeout(timer);
  unlock();
}
