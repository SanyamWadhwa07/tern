// `tern doctor`: what is set up and what is not. Without --live it only lists models, which costs
// nothing. With --live it sends one provider three tiny requests, the three things a run depends on:
// a streamed answer, a tool call, and an answer that uses the tool's result.
import { spawnSync } from "node:child_process";
import type { Llm, Message } from "./llm.ts";
import { hasSapwood } from "./memory.ts";
import { tools } from "./prompt.ts";
import { type Config, keyFor, listModels, PROVIDERS } from "./providers.ts";
import { repairCalls } from "./repair.ts";

export type Step = { name: string; ok: boolean; detail: string };

const WORD = "kittiwake"; // something the model can only know from the tool result

export async function liveCheck(llm: Pick<Llm, "chat">): Promise<Step[]> {
  const steps: Step[] = [];
  const step = async (name: string, run: () => Promise<string | false>) => {
    try {
      const detail = await run();
      steps.push({ name, ok: detail !== false, detail: detail || "the model did not do it" });
    } catch (e) {
      steps.push({ name, ok: false, detail: (e as Error).message });
    }
    return steps.at(-1)!.ok;
  };
  const messages: Message[] = [{ role: "system", content: "Follow the instruction exactly." }, { role: "user", content: "Call the read tool with path note.txt. Then tell me the one word it holds." }];
  let callId = "";
  if (!(await step("streams an answer", async () => (await llm.chat([messages[0], { role: "user", content: "Reply with the word OK." }], tools())).text.trim().slice(0, 40) || false))) return steps;
  const called = await step("calls a tool", async () => {
    const r = await llm.chat(messages, tools());
    const call = repairCalls(r.calls, r.text).calls.find((c) => c.name === "read");
    if (!call) return false;
    callId = call.id;
    messages.push({
      role: "assistant",
      content: r.text || null,
      tool_calls: [{ id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }],
      ...(r.native && { native: r.native }),
      ...(r.reasoning_content !== undefined && { reasoning_content: r.reasoning_content }),
    });
    return JSON.stringify(call.args);
  });
  if (!called) return steps;
  await step("uses the result", async () => {
    const r = await llm.chat([...messages, { role: "tool", tool_call_id: callId, content: WORD }], tools());
    return r.text.toLowerCase().includes(WORD) && WORD;
  });
  return steps;
}

/** One line per thing Tern depends on. Only local servers and providers with a key are contacted. */
export async function doctorLines(config: Config, list: typeof listModels = listModels): Promise<string[]> {
  const git = spawnSync("git", ["--version"], { encoding: "utf8", windowsHide: true });
  const lines = [
    `node       ${process.version}`,
    `git        ${git.status === 0 ? git.stdout.trim().replace("git version ", "") : "not found: changes made by shell commands will not be listed"}`,
    `memory     ${hasSapwood() ? "Sapwood" : "none (Sapwood is not installed)"}`,
    "",
  ];
  const providers = await Promise.all(
    PROVIDERS.map(async (p) => {
      const live = config.verified?.[p.id];
      const tested = live ? `verified live ${live.at.slice(0, 10)} with ${live.model}` : "not verified live";
      const key = keyFor(p, config);
      if (p.keyEnv.length && !key) return `${p.id.padEnd(10)} no key, ${tested}`;
      try {
        const modelCount = (await list(p.baseUrl, key, p.api)).length;
        return `${p.id.padEnd(10)} ready, ${modelCount} ${modelCount === 1 ? "model" : "models"}, ${tested}`;
      } catch (e) {
        return `${p.id.padEnd(10)} ${p.keyEnv.length ? `key set, but ${(e as Error).message}` : "not running"}, ${tested}`;
      }
    }),
  );
  return [...lines, ...providers, "", "Check one for real with: tern doctor --live --provider <id> --model <model>  (3 small requests, billed by paid providers)"];
}
