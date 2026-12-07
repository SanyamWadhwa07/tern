// OpenAI's Responses API, which the Codex models need and OpenAI's other models also take. Nothing is
// stored at OpenAI (`store: false`), so every reply's items, encrypted reasoning included, are sent back.
import type { Adapter, Message } from "../llm.ts";
import { nativeFor, withCalls } from "./native.ts";

type Item = Record<string, any> & { type?: string };

function items(m: Message, model: string): Item[] {
  if (m.role === "system") return []; // sent as `instructions`
  if (m.role === "user") return [{ role: "user", content: m.content }];
  if (m.role === "tool") return [{ type: "function_call_output", call_id: m.tool_call_id, output: m.content }];
  const out = withCalls(
    (nativeFor(m, model) as Item[] | undefined) ?? (m.content ? [{ role: "assistant", content: m.content }] : []),
    m.tool_calls,
    (i) => (i.type === "function_call" ? i.call_id : undefined),
    (c) => ({ type: "function_call", call_id: c.id, name: c.function.name, arguments: c.function.arguments }),
  );
  return out.every((i) => i.type === "reasoning") ? [] : out; // reasoning needs the item it led to
}

export const responses: Adapter = {
  path: "/responses",
  headers: (key) => ({ ...(key ? { Authorization: `Bearer ${key}` } : {}) }),

  body: (c, messages, tools) => ({
    model: c.model,
    instructions: messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n"),
    input: messages.flatMap((m) => items(m, c.model)),
    // Not strict: strict mode would make every optional argument required.
    tools: (tools as any[]).map((t) => ({ type: "function", name: t.function.name, description: t.function.description, parameters: t.function.parameters, strict: false })),
    store: false,
    stream: true,
    ...(c.temperature !== undefined ? { temperature: c.temperature } : {}),
    ...(c.maxTokens !== undefined ? { max_output_tokens: c.maxTokens } : {}),
  }),

  async read(events, c, onText) {
    const output: Item[] = [];
    let text = "";
    let end: any;
    for await (const e of events) {
      if (e.type === "error") throw new Error(`model error: ${e.message ?? e.error?.message ?? JSON.stringify(e)}`);
      if (e.type === "response.failed") throw new Error(`model error: ${e.response?.error?.message ?? "the response failed"}`);
      if (e.type === "response.output_text.delta") {
        text += e.delta;
        onText?.(e.delta);
      } else if (e.type === "response.output_item.done") output[e.output_index] = e.item;
      else if (e.type === "response.completed" || e.type === "response.incomplete") end = e.response;
    }
    if (!end) throw new Error("the model's reply was cut off: the stream closed early");
    const done = output.filter(Boolean);
    return {
      text,
      calls: done.filter((i) => i.type === "function_call").map((i) => ({ id: i.call_id, name: i.name, arguments: i.arguments })),
      usage: { prompt: end.usage?.input_tokens ?? 0, completion: end.usage?.output_tokens ?? 0 },
      finish: end.incomplete_details?.reason ?? end.status,
      native: { model: c.model, items: done },
    };
  },
};
