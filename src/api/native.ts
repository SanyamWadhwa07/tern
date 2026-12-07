// Sending a model's own reply back to it. Claude and OpenAI tie a model's thinking to the reply it came
// with, so Tern keeps each reply's items as the provider sent them, next to its own version.
import type { Message, ToolCall } from "../llm.ts";

/** The provider's own items for a reply, if this model wrote them. */
export function nativeFor(m: Extract<Message, { role: "assistant" }>, model: string): object[] | undefined {
  return m.native?.model === model ? m.native.items : undefined;
}

/** A reply's items with each call in its repaired form, plus the calls that were only in the text. */
export function withCalls<T extends object>(items: T[], calls: ToolCall[] = [], idOf: (item: T) => string | undefined, make: (c: ToolCall) => T): T[] {
  const left = new Map(calls.map((c) => [c.id, c]));
  const out = items.map((item) => {
    const call = left.get(idOf(item) ?? "");
    if (!call) return item;
    left.delete(call.id);
    return { ...item, ...make(call) };
  });
  return [...out, ...[...left.values()].map(make)];
}

/**
 * Forgets the providers' items. Thinking is only valid after the exact history that produced it, so
 * this must follow any change to an earlier message or to the system prompt.
 */
export function dropNative(messages: Message[]) {
  for (const m of messages) if (m.role === "assistant") delete m.native;
}
