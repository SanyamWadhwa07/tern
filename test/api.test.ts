// The Claude and OpenAI adapters and DeepSeek's reasoning rule, against event streams in the shapes
// the providers document. Offline: none of this shows that a live account accepts the request.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/agent.ts";
import { wholeFile } from "../src/edit/strategy.ts";
import { Llm, type LlmConfig } from "../src/llm.ts";
import { findProvider, listModels } from "../src/providers.ts";

/** Plays one list of events per request and records the requests. */
function server(...replies: object[][]) {
  const requests: { url: string; headers: Record<string, string>; body: any }[] = [];
  const f = async (url: string | URL, init: RequestInit = {}) => {
    requests.push({ url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    const events = replies[Math.min(requests.length, replies.length) - 1];
    return new Response(events.map((e: any) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
  };
  return { fetch: f as typeof fetch, requests };
}

const start = (config: Partial<LlmConfig>, o: { contextLimit?: number } = {}) => {
  const cwd = mkdtempSync(join(tmpdir(), "tern-api-"));
  writeFileSync(join(cwd, "a.txt"), "hello\n");
  return run({ llm: new Llm({ baseUrl: "http://fake/v1", model: "m", apiKey: "k", retries: 0, ...config }), task: "Say what a.txt holds.", cwd, edit: wholeFile, selfCheck: false, ...o });
};

// ------------------------------------------------------------------ Claude

const claude = (blocks: object[][], stop: string, extra = {}) => [
  { type: "message_start", message: { usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 1 } } },
  { type: "ping" },
  ...blocks.flatMap(([block, ...deltas], index) => [{ type: "content_block_start", index, content_block: block }, ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })), { type: "content_block_stop", index }]),
  { type: "message_delta", delta: { stop_reason: stop, ...extra }, usage: { output_tokens: 42 } },
  { type: "message_stop" },
];
const thinking = [{ type: "thinking", thinking: "", signature: "" }, { type: "thinking_delta", thinking: "" }, { type: "signature_delta", signature: "sig1" }];
const toolUse = (id: string, name: string, ...json: string[]) => [{ type: "tool_use", id, name, input: {} }, ...json.map((partial_json) => ({ type: "input_json_delta", partial_json }))];

test("Claude: request format, streamed calls, and thinking sent back with both tool results", async () => {
  const s = server(
    claude([thinking, [{ type: "text", text: "" }, { type: "text_delta", text: "Looking." }], toolUse("toolu_1", "read", '{"file', '_path": "a.txt"}'), toolUse("toolu_2", "read", '{"path": "nope"}')], "tool_use"),
    claude([toolUse("toolu_3", "done", '{"summary": "hello"}')], "tool_use"),
  );
  const r = await start({ api: "anthropic", fetch: s.fetch, temperature: 0.2 });
  assert.equal(r.status, "done");
  assert.deepEqual(r.usage, { prompt: 2 * 3210, completion: 84 });

  const [first, second] = s.requests;
  assert.equal(first.url, "http://fake/v1/messages");
  assert.deepEqual([first.headers["x-api-key"], first.headers["anthropic-version"], first.headers.Authorization], ["k", "2026-10-21", undefined]);
  assert.match(first.body.system, /^You are Tern/);
  assert.equal("temperature" in first.body, false);
  assert.deepEqual(first.body.tools.map((t: any) => [t.name, t.input_schema.type]), [["read", "object"], ["edit", "object"], ["bash", "object"], ["done", "object"]]);
  assert.deepEqual(first.body.messages, [{ role: "user", content: [{ type: "text", text: "Say what a.txt holds." }] }]);

  assert.deepEqual(second.body.messages.slice(1), [
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "", signature: "sig1" },
        { type: "text", text: "Looking." },
        { type: "tool_use", id: "toolu_1", name: "read", input: { path: "a.txt" } }, // the repaired argument name
        { type: "tool_use", id: "toolu_2", name: "read", input: { path: "nope" } },
      ],
    },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_1", content: "hello" },
        { type: "tool_result", tool_use_id: "toolu_2", content: "error: no such file or directory: nope", is_error: true },
      ],
    },
  ]);
});

test("Claude: a call cut off mid-JSON is answered with an error, never run", async () => {
  const s = server(claude([toolUse("toolu_1", "edit", '{"path": "a.txt", "text": "half of')], "max_tokens"), claude([toolUse("toolu_2", "done", "{}")], "tool_use"));
  const r = await start({ api: "anthropic", fetch: s.fetch });
  assert.equal(r.badCalls, 1);
  assert.deepEqual(s.requests[1].body.messages[1].content, [{ type: "tool_use", id: "toolu_1", name: "edit", input: {} }]);
  assert.match(s.requests[1].body.messages[2].content[0].content, /^error: could not read the arguments/);
});

test("Claude: a turn of thinking alone is left out; a refusal, an error and an early close end the run", async () => {
  const s = server(claude([thinking], "end_turn"), claude([toolUse("toolu_1", "done", "{}")], "tool_use"));
  assert.equal((await start({ api: "anthropic", fetch: s.fetch })).status, "done");
  assert.deepEqual(s.requests[1].body.messages.map((m: any) => [m.role, m.content.length]), [["user", 2]]);

  const ends = async (events: object[]) => (await start({ api: "anthropic", fetch: server(events).fetch })).error;
  assert.equal(await ends(claude([], "refusal", { stop_details: { type: "refusal", category: "cyber" } })), "the model declined this request (cyber)");
  assert.equal(await ends([{ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]), "model error: Overloaded");
  assert.match((await ends(claude([toolUse("t", "done", "{}")], "tool_use").slice(0, -1)))!, /closed early/);
});

test("trimming old output also drops the thinking that came after it", async () => {
  const long = (i: number) => JSON.stringify({ command: `node -e "console.log('${i}'.repeat(3000))"` }); // each different, or it counts as a loop
  const turns = Array.from({ length: 8 }, (_, i) => claude([thinking, toolUse(`toolu_${i}`, "bash", long(i))], "tool_use"));
  const s = server(...turns, claude([toolUse("toolu_9", "done", "{}")], "tool_use"));
  await start({ api: "anthropic", fetch: s.fetch }, { contextLimit: 8000 });
  const thoughts = (n: number) => JSON.stringify(s.requests[n].body.messages).split('"sig1"').length - 1;
  const trimmedAt = s.requests.findIndex((q) => JSON.stringify(q.body.messages).includes("[trimmed:"));
  assert.ok(trimmedAt > 6, `trimmed at request ${trimmedAt}`);
  assert.equal(thoughts(trimmedAt - 1), trimmedAt - 1);
  assert.equal(thoughts(trimmedAt), 0);
});

// ------------------------------------------------------------------ OpenAI

const openai = (items: object[], end: object = { type: "response.completed", response: { status: "completed", usage: { input_tokens: 75, output_tokens: 20 } } }) => [
  { type: "response.created", response: {} },
  ...items.flatMap((item: any, output_index) => [
    { type: "response.output_item.added", output_index, item: { ...item, arguments: "" } },
    ...(item.type === "message" ? [{ type: "response.output_text.delta", output_index, delta: item.content[0].text }] : []),
    { type: "response.output_item.done", output_index, item },
  ]),
  end,
];
const reasoning = { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "secret" };
const fnCall = (call_id: string, name: string, args: string) => ({ type: "function_call", id: `fc_${call_id}`, call_id, name, arguments: args });

test("OpenAI: nothing stored, and every item is sent back with the repaired call", async () => {
  const message = { type: "message", id: "msg_1", role: "assistant", phase: "commentary", content: [{ type: "output_text", text: "Looking." }] };
  const s = server(openai([reasoning, message, fnCall("call_1", "read", '{"file_path":"a.txt"}')]), openai([fnCall("call_2", "done", "{}")]));
  const r = await start({ api: "responses", fetch: s.fetch });
  assert.equal(r.status, "done");
  assert.deepEqual(r.usage, { prompt: 150, completion: 40 });
  const [first, second] = s.requests;
  assert.equal(first.url, "http://fake/v1/responses");
  assert.equal(first.headers.Authorization, "Bearer k");
  assert.deepEqual([first.body.store, first.body.stream], [false, true]);
  assert.match(first.body.instructions, /^You are Tern/);
  assert.deepEqual(Object.keys(first.body.tools[0]), ["type", "name", "description", "parameters", "strict"]);
  assert.deepEqual(second.body.input, [
    { role: "user", content: "Say what a.txt holds." },
    reasoning,
    message,
    fnCall("call_1", "read", '{"path":"a.txt"}'),
    { type: "function_call_output", call_id: "call_1", output: "hello" },
  ]);
});

test("OpenAI: a failed response and an early close end the run", async () => {
  const ends = async (events: object[]) => (await start({ api: "responses", fetch: server(events).fetch })).error;
  assert.equal(await ends(openai([], { type: "response.failed", response: { error: { message: "server_error" } } })), "model error: server_error");
  assert.equal(await ends([{ type: "error", message: "bad key" }]), "model error: bad key");
  assert.match((await ends([{ type: "response.created" }]))!, /closed early/);
});

// ------------------------------------------------------------------ chat

test("reasoning_content goes back to DeepSeek and to nobody else", async () => {
  const call = (name: string, args: string) => [{ choices: [{ delta: { reasoning_content: "hm" } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, id: `c_${name}`, function: { name, arguments: args } }] }, finish_reason: "tool_calls" }] }];
  for (const replayReasoning of [true, false]) {
    const s = server(call("read", '{"path":"a.txt"}'), call("done", "{}"));
    await start({ fetch: s.fetch, replayReasoning });
    assert.equal(s.requests[1].body.messages[2].reasoning_content, replayReasoning ? "hm" : undefined);
    assert.equal("usage" in s.requests[0].body, false); // OpenRouter's field; strict servers refuse it
  }
  assert.equal(findProvider("deepseek")!.replayReasoning, true);
});

test("listing models uses each provider's own headers", async () => {
  const seen: [string, unknown][] = [];
  const f = (async (url: string, init: RequestInit) => (seen.push([url, init.headers]), Response.json({ data: [{ id: "b" }, { id: "a" }] }))) as unknown as typeof fetch;
  assert.deepEqual(await listModels("http://x/v1", "k", "anthropic", f), ["a", "b"]);
  await listModels("http://x/v1", "k", undefined, f);
  assert.deepEqual(seen, [
    ["http://x/v1/models?limit=1000", { "anthropic-version": "2026-10-21", "x-api-key": "k" }],
    ["http://x/v1/models", { Authorization: "Bearer k" }],
  ]);
});
