// One trial of the gate experiment, inside a container (started by gate.mjs). Runs Tern on /work and
// copies the files to /out/first at the model's first done claim, before the gate's verdict reaches it.
import { appendFileSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { run } from "../../src/agent.ts";
import { Llm, type Message } from "../../src/llm.ts";

// Tern's prompt says done runs the checks. A plain loop would not say that, and it could invite early
// claims, so this experiment removes it for both sides.
const PROMISES: [string, string][] = [
  [" done runs the task's checks; if they fail, you get the output and keep working.", ""],
  ["Finish. The task's checks run; if they fail you keep working.", "Finish."],
];
function neutral<T>(value: T, [from, to]: [string, string]): T {
  const s = JSON.stringify(value);
  if (!s.includes(from)) throw new Error(`prompt changed, not found: ${from}`);
  return JSON.parse(s.replace(from, to));
}
const llm = new Llm({ baseUrl: process.env.MODEL_URL!, model: "qwen3.5-9b", temperature: 0.3, maxTokens: 2048, idleMs: 600_000 });
const t0 = Date.now();
let first: { seconds: number; turn: number } | undefined;

const r = await run({
  llm: {
    chat: (messages: Message[], tools: object[], signal?: AbortSignal) =>
      llm.chat([neutral(messages[0], PROMISES[0]), ...messages.slice(1)], neutral(tools, PROMISES[1]), signal),
  },
  task: readFileSync("/in/task.txt", "utf8"),
  cwd: "/work",
  checks: ["timeout 30 node --test test/visible.test.js"],
  protect: ["test"],
  maxTurns: 25,
  timeLimitMs: 600_000,
  onEvent: (e) => {
    appendFileSync("/out/events.jsonl", JSON.stringify({ at: new Date().toISOString(), ...e }) + "\n");
    if (e.type === "claim" && !first) {
      first = { seconds: (Date.now() - t0) / 1000, turn: e.claim.turn };
      cpSync("/work", "/out/first", { recursive: true });
    }
  },
});
cpSync("/work", "/out/final", { recursive: true });
const { messages, ...rest } = r;
writeFileSync("/out/result.json", JSON.stringify({ ...rest, seconds: (Date.now() - t0) / 1000, first: first ?? null }, null, 2));
