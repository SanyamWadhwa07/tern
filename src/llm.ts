// The streaming model client: one fetch, no SDK. This file sends the request, retries it and watches
// for a stalled stream; an adapter in api/ speaks the provider's format. Every adapter returns the
// same thing: the reply's text, its raw tool calls (the repair layer reads them next) and the usage.
import { anthropic } from "./api/anthropic.ts";
import { callRejected, chat } from "./api/chat.ts";
import { responses } from "./api/responses.ts";
import type { RawCall } from "./repair.ts";

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
/** A reply as the provider sent it, thinking included, to send back with the next request. */
export type Native = { model: string; items: object[] };
export type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[]; native?: Native; reasoning_content?: string }
  | { role: "tool"; tool_call_id: string; content: string };

export type Usage = { prompt: number; completion: number; cost?: number };
export type Reply = { text: string; calls: RawCall[]; usage: Usage; finish?: string; native?: Native; reasoning_content?: string; rejected?: string };

export type Api = "chat" | "anthropic" | "responses";
export type LlmConfig = {
  baseUrl: string; // e.g. https://openrouter.ai/api/v1
  model: string;
  api?: Api; // default chat
  apiKey?: string;
  temperature?: number; // not sent to Claude, which rejects it
  maxTokens?: number;
  replayReasoning?: boolean; // chat only: DeepSeek fails a request whose history lacks reasoning_content
  idleMs?: number; // abort when the stream sends nothing for this long
  retries?: number; // for 429, 5xx and network errors before any byte arrives
  maxWaitMs?: number; // longest wait a rate limit may ask for, default 90 s; a longer one fails the request
  backoffMs?: number; // first retry wait; each next one is 4 times longer
  onHeaders?: (h: Headers) => void; // each response's headers, which say what is left of a rate limit
  fetch?: typeof fetch; // tests pass a scripted model here
};

export type Adapter = {
  path: string;
  headers(key?: string): Record<string, string>;
  body(c: LlmConfig, messages: Message[], tools: object[]): object;
  read(events: AsyncIterable<any>, c: LlmConfig, onText?: (delta: string) => void): Promise<Reply>;
};

export const ADAPTERS: Record<Api, Adapter> = { chat, anthropic, responses };
export const OPENROUTER = "https://openrouter.ai/api/v1";

/** Splits an SSE byte stream into the JSON payloads of its `data:` lines. */
export async function* sseData(body: AsyncIterable<Uint8Array>, touch?: () => void): AsyncGenerator<any> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      touch?.();
      yield JSON.parse(data);
    }
  }
}

async function* events(...list: any[]): AsyncGenerator<any> {
  yield* list;
}

function parseJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {}
}

export class Llm {
  readonly config: LlmConfig;
  constructor(config: LlmConfig) {
    this.config = config;
  }

  async chat(messages: Message[], tools: object[], signal?: AbortSignal, onText?: (delta: string) => void): Promise<Reply> {
    const c = this.config;
    const adapter = ADAPTERS[c.api ?? "chat"];
    const body = JSON.stringify(adapter.body(c, messages, tools));
    const headers = { "Content-Type": "application/json", ...adapter.headers(c.apiKey) };
    const doFetch = c.fetch ?? fetch;
    const retries = c.retries ?? 2;

    const backoff = (attempt: number, ms = (c.backoffMs ?? 1000) * 4 ** attempt) =>
      new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => (signal?.removeEventListener("abort", stop), resolve()), ms);
        const stop = () => (clearTimeout(t), reject(signal!.reason));
        signal?.addEventListener("abort", stop, { once: true });
      });

    let waits = 0;
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted(); // a listener added to an already aborted signal never fires
      const ctrl = new AbortController();
      const onAbort = () => ctrl.abort(signal?.reason);
      signal?.addEventListener("abort", onAbort);
      let idle: NodeJS.Timeout | undefined;
      const touch = () => {
        clearTimeout(idle);
        idle = setTimeout(() => ctrl.abort(new Error(`model sent nothing for ${(c.idleMs ?? 120_000) / 1000} s`)), c.idleMs ?? 120_000);
      };
      try {
        touch();
        let res: Response;
        try {
          res = await doFetch(`${c.baseUrl.replace(/\/$/, "")}${adapter.path}`, { method: "POST", headers, body, signal: ctrl.signal });
        } catch (e) {
          if (signal?.aborted || attempt >= retries) throw e;
          await backoff(attempt);
          continue;
        }
        c.onHeaders?.(res.headers);
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          const failed = res.status === 400 ? parseJson(text) : undefined;
          if (callRejected(failed?.error)) return await adapter.read(events(failed), c, onText);
          const detail = text.slice(0, 500);
          // A free tier's per-minute limit says how long to wait. That is not a failure, so it has its own count.
          const after = res.status === 429 && res.headers.has("retry-after") ? Number(res.headers.get("retry-after")) * 1000 : NaN;
          if (after >= 0 && after <= (c.maxWaitMs ?? 90_000) && waits++ < 10) {
            clearTimeout(idle);
            await backoff(0, after);
            attempt--;
            continue;
          }
          if (after >= 0) throw new Error(`rate limit: the provider asks to wait ${Math.ceil(after / 1000)} s. ${detail}`);
          if ((res.status === 429 || res.status >= 500) && attempt < retries) {
            await backoff(attempt);
            continue;
          }
          throw new Error(`model request failed: HTTP ${res.status} ${detail}`);
        }
        return await adapter.read(sseData(res.body!, touch), c, onText);
      } finally {
        clearTimeout(idle);
        signal?.removeEventListener("abort", onAbort);
      }
    }
  }
}
