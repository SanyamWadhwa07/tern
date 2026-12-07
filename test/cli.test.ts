// The CLI's guard rails and key handling, run as a real process. None of these reach a model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEY_VARS = ["TERN_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "NVIDIA_API_KEY", "DEEPSEEK_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "TERN_MODEL", "TERN_BASE_URL"];

const cli = (args: string[], o: { env?: Record<string, string>; input?: string; config?: string } = {}) => {
  const env: Record<string, string | undefined> = { ...process.env, TERN_MEMORY: "off", TERN_CONFIG: o.config ?? join(mkdtempSync(join(tmpdir(), "tern-cfg-")), "config.json"), ...o.env };
  for (const k of KEY_VARS) if (!o.env?.[k]) delete env[k];
  return spawnSync(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "src/cli.ts", ...args], { encoding: "utf8", env, input: o.input ?? "" });
};
const NOBODY = "http://localhost:9/v1"; // nothing listens here

test("--help and --version", () => {
  const r = cli(["--help"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^Usage: tern \[options\] \["task"\]/);
  assert.match(r.stdout, /local, ollama, openrouter, groq, google, nvidia, deepseek, openai, anthropic/);
  assert.match(cli(["--version"]).stdout, /^tern \d+\.\d+\.\d+/);
});

test("refuses to start without a task, a model, or a key for a remote endpoint", () => {
  assert.match(cli([]).stderr, /^No task given/);
  assert.match(cli(["--base-url", NOBODY, "fix it"]).stderr, /^No model given: pass --model or set TERN_MODEL, or start the local server/);
  const noKey = cli(["--provider", "groq", "--model", "some/model", "fix it"]);
  assert.equal(noKey.status, 2);
  assert.match(noKey.stderr, /^No API key for Groq: set GROQ_API_KEY or run `tern key groq`/);
  assert.match(cli(["--provider", "nope", "fix it"]).stderr, /^Unknown provider "nope"/);
  const badLimit = cli(["--model", "m", "--base-url", NOBODY, "--time-limit", "ten", "fix it"]);
  assert.equal(badLimit.status, 2);
  assert.match(badLimit.stderr, /^--time-limit must be a positive number, got "ten"/);
  assert.match(cli(["--model", "m", "--base-url", NOBODY, "--memory", "vouch", "fix it"]).stderr, /^--memory is sapwood or off/);
});

test("keys: saved from a pipe, listed masked, used, and kept readable by the owner only", () => {
  const config = join(mkdtempSync(join(tmpdir(), "tern-cfg-")), "config.json");
  const saved = cli(["key", "groq"], { input: "gsk_test_1234567890abcdef\n", config });
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, /^Saved gsk_\.\.\.cdef for Groq/);
  assert.deepEqual(JSON.parse(readFileSync(config, "utf8")).keys, { groq: "gsk_test_1234567890abcdef" });
  if (process.platform !== "win32") assert.equal(statSync(config).mode & 0o777, 0o600);
  const list = cli(["key"], { config }).stdout;
  assert.match(list, /^groq\s+gsk_\.\.\.cdef$/m);
  assert.match(list, /^openrouter\s+not set\s+get one: https:\/\/openrouter\.ai\/keys$/m);
  assert.match(list, /^local\s+no key needed$/m);
  assert.doesNotMatch(list, /1234567890/);
  // With the key saved, Groq passes the key check and stops only at the missing task.
  assert.match(cli(["--provider", "groq", "--model", "m"], { config }).stderr, /^No task given/);
});

test("an environment variable wins over the saved key", () => {
  const config = join(mkdtempSync(join(tmpdir(), "tern-cfg-")), "config.json");
  cli(["key", "groq"], { input: "saved-key-0000\n", config });
  assert.match(cli(["key"], { config, env: { GROQ_API_KEY: "env-key-99999999" } }).stdout, /^groq\s+env-\.\.\.9999$/m);
});

test("use sets the default provider and model", () => {
  const config = join(mkdtempSync(join(tmpdir(), "tern-cfg-")), "config.json");
  assert.match(cli(["use", "groq", "qwen/qwen3.8-27b"], { config }).stdout, /^Default: Groq, qwen\/qwen3\.8-27b\./);
  assert.deepEqual(JSON.parse(readFileSync(config, "utf8")), { provider: "groq", model: "qwen/qwen3.8-27b" });
  assert.match(cli(["fix it"], { config }).stderr, /^No API key for Groq/);
});
