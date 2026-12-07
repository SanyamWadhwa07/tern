// Claude, through Anthropic's own Messages API. Two things differ from the chat format: tool results
// travel inside user messages, and the model's thinking blocks must come back unchanged with them.
// Temperature is not sent: this API version rejects it on every model.
import type { Adapter, Message } from "../llm.ts";
import type { RawCall } from "../repair.ts";
import { nativeFor, withCalls } from "./native.ts";

type Block = Record<string, any> & { type: string };

const parse = (json: string) => {
  const v = JSON.parse(json || "{}");
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
};

function assistant(m: Extract<Message, { role: "assistant" }>, model: string): Block[] {
  const text: Block[] = m.content?.trim() ? [{ type: "text", text: m.content }] : [];
  const blocks = withCalls(
    (nativeFor(m, model) as Block[] | undefined) ?? text,
    m.tool_calls,
    (b) => (b.type === "tool_use" ? b.id : undefined),
    (c) => ({ type: "tool_use", id: c.id, name: c.function.name, input: parse(c.function.arguments) }),
  );
  return blocks.every((b) => /thinking$/.test(b.type)) ? [] : blocks; // a turn of thinking alone is not accepted
}

function convert(messages: Message[], model: string) {
  const out: { role: "user" | "assistant"; content: Block[] }[] = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    const role = m.role === "assistant" ? "assistant" : "user";
    const content: Block[] =
      m.role === "assistant"
        ? assistant(m, model)
        : m.role === "tool"
          ? [{ type: "tool_result", tool_use_id: m.tool_call_id, content: m.content, ...(m.content.startsWith("error:") ? { is_error: true } : {}) }]
          : [{ type: "text", text: m.content }];
    if (!content.length) continue;
    // All results of one turn belong in one user message.
    if (out.at(-1)?.role === role && role === "user") out.at(-1)!.content.push(...content);
    else out.push({ role, content });
  }
  return out;
}

export const anthropic: Adapter = {
  path: "/messages",
  headers: (key) => ({ "anthropic-version": "2026-10-21", ...(key ? { "x-api-key": key } : {}) }),

  body: (c, messages, tools) => ({
    model: c.model,
    max_tokens: c.maxTokens ?? 64_000,
    stream: true,
    cache_control: { type: "ephemeral" }, // each turn rereads the one before it from the cache
    system: messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n"),
    // Eager: a long edit streams as it is written. Its JSON is unchecked, which the repair layer handles.
    tools: (tools as any[]).map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters, eager_input_streaming: true })),
    messages: convert(messages, c.model),
  }),

  async read(events, c, onText) {
    const blocks: Block[] = [];
    const json: string[] = []; // each tool call's arguments, by block index
    const usage = { prompt: 0, completion: 0 };
    let finish: string | undefined;
    let ended = false;
    for await (const e of events) {
      if (e.type === "error") throw new Error(`model error: ${e.error?.message ?? JSON.stringify(e.error)}`);
      if (e.type === "message_start") {
        const u = e.message.usage ?? {};
        usage.prompt = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      } else if (e.type === "content_block_start") {
        blocks[e.index] = { ...e.content_block };
        json[e.index] = "";
      } else if (e.type === "content_block_delta") {
        const b = blocks[e.index];
        const d = e.delta;
        if (d.type === "text_delta") {
          b.text += d.text;
          onText?.(d.text);
        } else if (d.type === "input_json_delta") json[e.index] += d.partial_json;
        else if (d.type === "thinking_delta") b.thinking += d.thinking;
        else if (d.type === "signature_delta") b.signature = (b.signature ?? "") + d.signature;
      } else if (e.type === "message_delta") {
        usage.completion = e.usage?.output_tokens ?? usage.completion;
        finish = e.delta?.stop_reason ?? finish;
        if (finish === "refusal") throw new Error(`the model declined this request${e.delta.stop_details?.category ? ` (${e.delta.stop_details.category})` : ""}`);
      } else if (e.type === "message_stop") ended = true;
    }
    if (!ended) throw new Error("the model's reply was cut off: the stream closed early");
    const calls: RawCall[] = blocks.flatMap((b, i) => (b.type === "tool_use" ? [{ id: b.id, name: b.name, arguments: json[i] }] : []));
    return {
      text: blocks.filter((b) => b.type === "text").map((b) => b.text).join(""),
      calls,
      usage,
      finish,
      native: { model: c.model, items: blocks.filter((b) => b.type !== "text" || b.text.trim()) },
    };
  },
};
