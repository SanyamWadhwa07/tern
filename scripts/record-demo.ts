// Records docs/demo/offline.cast: the real Tern CLI and interface on the toy bug fix from the test
// suite, driven by the scripted model over local HTTP. The model's replies are scripted, so the page
// that plays this says so; a recording with a real model replaces it once one has run.
//   node --experimental-strip-types scripts/record-demo.ts
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { anchorOf, scriptedModel, type Step } from "../test/fake.ts";

const slow = (ms: number, step: Step): Step => (typeof step === "function" ? step : step); // pacing is done by the server below
const steps: Step[] = [
  { text: "I'll read the code and its test first.", calls: [{ name: "read", args: { path: "math.cjs" } }, { name: "read", args: { path: "tests/check.cjs" } }] },
  { calls: [{ name: "done", args: { summary: "looks fine" } }] },
  (msgs) => ({ text: "The check fails: add() subtracts. Fixing line 2.", calls: [{ name: "edit", args: { path: "math.cjs", start: anchorOf(msgs, "return a - b"), text: "  return a + b;" } }] }),
  { text: '<tool_call><function=bash><parameter=cmd>node tests/check.cjs</parameter></function></tool_call>' },
  { calls: [{ name: "done", args: { summary: "add() now adds; the check passes" } }] },
].map((s) => slow(0, s));

const PACE = [1800, 1400, 2200, 1600, 1200]; // ms the "model" takes per reply, so the tern has time to fly
const m = scriptedModel(steps);
let n = 0;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url?.endsWith("/models")) return res.end(JSON.stringify({ data: [{ id: "scripted-test-model" }] }));
  await new Promise((r) => setTimeout(r, PACE[Math.min(n++, PACE.length - 1)]));
  const r = await m.fetch(`http://fake${req.url}`, { method: "POST", body });
  res.writeHead(r.status, { "Content-Type": "text/event-stream" });
  for await (const chunk of r.body!) {
    res.write(chunk);
    await new Promise((t) => setTimeout(t, 25)); // stream like a model, a chunk at a time
  }
  res.end();
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;

const work = mkdtempSync(join(tmpdir(), "tern-demo-"));
writeFileSync(join(work, "math.cjs"), "function add(a, b) {\n  return a - b;\n}\nmodule.exports = { add };\n");
mkdirSync(join(work, "tests"));
writeFileSync(join(work, "tests", "check.cjs"), 'const { add } = require("../math.cjs");\nif (add(2, 3) !== 5) {\n  console.error(`add(2, 3) returned ${add(2, 3)}, expected 5`);\n  process.exit(1);\n}\nconsole.log("ok");\n');

const cast = resolve("docs/demo/offline.cast");
mkdirSync(resolve("docs/demo"), { recursive: true });
const child = spawn(
  process.execPath,
  ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", resolve("src/cli.ts"), "--base-url", url, "--cwd", work, "--check", "node tests/check.cjs", "--protect", "tests", "--log-dir", join(work, ".tern-log"), "--record", cast, "Fix add() in math.cjs so the check passes."],
  { cwd: work, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, TERN_FORCE_TTY: "1", TERN_CONFIG: join(work, "config.json") } },
);
child.on("close", (code) => {
  server.close();
  console.log(`\nrecorded ${cast} (exit ${code})`);
});
