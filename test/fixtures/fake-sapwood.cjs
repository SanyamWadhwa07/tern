// Stands in for sapwood.py in tests: answers `hook <event> --harness tern` the way Sapwood does, with
// the context in hookSpecificOutput.additionalContext, echoing what it was sent.
const event = process.argv[3];
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  const payload = JSON.parse(input || "{}");
  if (event === "post-tool") return process.env.FAKE_SAPWOOD_LOG && require("node:fs").writeFileSync(process.env.FAKE_SAPWOOD_LOG, input);
  const harness = process.argv[process.argv.indexOf("--harness") + 1];
  const text = event === "session-start" ? `# Memory index for ${harness} (${process.env.SAPWOOD_HARNESS})` : `- note-about: ${payload.prompt}`;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }) + "\n");
});
