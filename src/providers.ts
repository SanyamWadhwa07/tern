// Where models come from, and where their keys are kept. A provider is an address, the name of its
// key and the API it speaks: OpenAI-compatible chat unless it says otherwise.
// Keys are read from the environment first, then from ~/.tern/config.json (written by `tern key`).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ADAPTERS, type Api } from "./llm.ts";

export type Provider = { id: string; name: string; baseUrl: string; keyEnv: string[]; keysAt?: string; api?: Api; replayReasoning?: boolean; contextLimit?: number };

export const PROVIDERS: Provider[] = [
  { id: "local", name: "Local server (llama.cpp, LM Studio, vLLM)", baseUrl: "http://127.0.0.1:8080/v1", keyEnv: [] },
  { id: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", keyEnv: [] },
  { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", keyEnv: ["OPENROUTER_API_KEY"], keysAt: "https://openrouter.ai/keys" },
  { id: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", keyEnv: ["GROQ_API_KEY"], keysAt: "https://console.groq.com/keys", contextLimit: 7000 }, // the free tier takes 7,000 input tokens a minute
  { id: "google", name: "Google AI Studio", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyEnv: ["GEMINI_API_KEY", "GOOGLE_API_KEY"], keysAt: "https://aistudio.google.com/apikey" },
  { id: "nvidia", name: "NVIDIA build", baseUrl: "https://integrate.api.nvidia.com/v1", keyEnv: ["NVIDIA_API_KEY"], keysAt: "https://build.nvidia.com" },
  { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com", keyEnv: ["DEEPSEEK_API_KEY"], keysAt: "https://platform.deepseek.com/api_keys", replayReasoning: true },
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", keyEnv: ["OPENAI_API_KEY"], keysAt: "https://platform.openai.com/api-keys", api: "responses" },
  { id: "anthropic", name: "Claude API", baseUrl: "https://api.anthropic.com/v1", keyEnv: ["ANTHROPIC_API_KEY"], keysAt: "https://platform.claude.com/settings/keys", api: "anthropic" },
];

export type Config = { provider?: string; model?: string; theme?: string; keys?: Record<string, string>; verified?: Record<string, { model: string; at: string }> };

export const configPath = () => process.env.TERN_CONFIG || join(homedir(), ".tern", "config.json");

export function loadConfig(path = configPath()): Config {
  try {
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Config) : {};
  } catch {
    throw new Error(`${path} is not valid JSON. Fix or delete it.`);
  }
}

/** Saves the config readable by its owner only, since it can hold API keys. */
export function saveConfig(c: Config, path = configPath()) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {}
}

export const findProvider = (id: string) => PROVIDERS.find((p) => p.id === id);

export const isLocal = (url: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|host\.docker\.internal)[:/]/.test(url);

/** The key for a provider: TERN_API_KEY, then the provider's own variables, then the config file. */
export function keyFor(p: Provider, c: Config, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.TERN_API_KEY) return env.TERN_API_KEY;
  for (const name of p.keyEnv) if (env[name]) return env[name];
  return c.keys?.[p.id];
}

export const mask = (key: string) => (key.length <= 8 ? "****" : `${key.slice(0, 4)}...${key.slice(-4)}`);

/** Asks an endpoint which models it serves. */
export async function listModels(baseUrl: string, key?: string, api: Api = "chat", f: typeof fetch = fetch): Promise<string[]> {
  const res = await f(`${baseUrl.replace(/\/$/, "")}/models${api === "anthropic" ? "?limit=1000" : ""}`, { headers: ADAPTERS[api].headers(key) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${baseUrl}/models`);
  const body = (await res.json()) as { data?: { id: string }[] };
  return (body.data ?? []).map((m) => m.id).sort();
}
