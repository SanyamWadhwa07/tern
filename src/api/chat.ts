// OpenAI-compatible /chat/completions: local servers, Groq, Gemini, NVIDIA, OpenRouter and DeepSeek.
// Tern's own message format is this one, so messages go out almost as they are.
import type { Adapter, Usage } from "../llm.ts";

export const chat: Adapter = {
  path: "/chat/completions",
  headers: (key) => ({ ...(key ? { Authorization: `Bearer ${key}` } : {}) }),

  body: (c, messages, tools) => ({
    model: c.model,
    messages: messages.map((m) => {
      if (m.role !== "assistant") return m;
      const { native, reasoning_content, ...rest } = m;
      return c.replayReasoning && reasoning_content !== undefined ? { ...rest, reasoning_content } : rest;
    }),
    tools,
    tool_choice: "auto",
    stream: true,
    stream_options: { include_usage: true },
    ...(c.baseUrl.includes("openrouter.ai") ? { usage: { include: true } } : {}), // puts the cost in the last chunk
    ...(c.temperature !== undefined ? { temperature: c.temperature } : {}),
    ...(c.maxTokens !== undefined ? { max_tokens: c.maxTokens } : {}),
  }),

  async read(events, c, onText) {
    let text = "";
    let reasoning = "";
    let finish: string | undefined;
    const usage: Usage = { prompt: 0, completion: 0 };
    // Fragments arrive keyed by index (OpenAI, vLLM, llama.cpp) or as whole calls with no index (Gemini).
    const parts = new Map<number | string, { id: string; name: string; arguments: string }>();
    for await (const chunk of events) {
      if (chunk.error) throw new Error(`model error: ${chunk.error.message ?? JSON.stringify(chunk.error)}`);
      if (chunk.usage) {
        usage.prompt = chunk.usage.prompt_tokens ?? usage.prompt;
        usage.completion = chunk.usage.completion_tokens ?? usage.completion;
        if (typeof chunk.usage.cost === "number") usage.cost = chunk.usage.cost;
      }
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finish = choice.finish_reason;
      const d = choice.delta ?? {};
      if (typeof d.reasoning_content === "string") reasoning += d.reasoning_content;
      if (typeof d.content === "string" && d.content) {
        text += d.content;
        onText?.(d.content);
      }
      for (const tc of d.tool_calls ?? []) {
        const key = tc.index ?? (tc.id || parts.size); // an empty id is no key: each whole call gets its own entry
        const p = parts.get(key) ?? { id: "", name: "", arguments: "" };
        if (tc.id) p.id = tc.id;
        if (tc.function?.name && tc.function.name !== p.name) p.name += tc.function.name; // some servers repeat it
        if (tc.function?.arguments) p.arguments += tc.function.arguments;
        parts.set(key, p);
      }
    }
    return { text, calls: [...parts.values()], usage, finish, ...(c.replayReasoning ? { reasoning_content: reasoning } : {}) };
  },
};
