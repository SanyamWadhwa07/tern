// The whole prompt the model sees before the task: a short system prompt and four tool schemas, both
// written for the edit strategy in use. A test keeps the two together under 1,000 tokens.
import { anchor, type EditStrategy } from "./edit/strategy.ts";
import type { EditSpec } from "./repair.ts";
import { isCmd } from "./shell.ts";

const basePrompt = (s: EditStrategy) => `You are Tern, a coding agent in a terminal. You finish the user's task by calling tools, one step at a time.

Tools:
- read: ${s.prompt.read}
- edit: ${s.prompt.edit}
- bash: run a shell command in the working directory. You see the exit code and output.
- done: say you are finished, with a one-line summary.

How to work:
1. Look first: read the relevant files and run the existing tests or commands before changing anything.
2. Make small edits. After each one, run something that shows whether it worked.
3. ${s.prompt.retry}
4. If a command fails, read the error and fix the cause. Do not repeat a failing command unchanged.
5. Use non-interactive commands: no editors or pagers, pass -y where asked, and run servers in the background with output to a file (cmd > log 2>&1 &).
6. Test files and checks may be read-only. Fix the code, not the tests.
7. Call done only after you have seen the result work. done runs the task's checks; if they fail, you get the output and keep working.`;

export const SYSTEM_PROMPT = basePrompt(anchor);

export const systemPrompt = (cwd: string, notesFile?: string, strategy: EditStrategy = anchor) =>
  `${basePrompt(strategy)}\n\nWorking directory: ${cwd.replaceAll("\\", "/")}. Give paths relative to it, like src/app.js.` +
  (isCmd ? "\nThe shell is Windows cmd.exe, not bash." : "") +
  (notesFile ? `\nNotes file: ${notesFile}. Keep your plan, findings and what is done there with edit. Old tool output may be trimmed later; your notes are shown again when it is.` : "");

const fn = (name: string, description: string, properties: Record<string, object>, required: string[]) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});
const str = (description: string) => ({ type: "string", description });
const int = (description: string) => ({ type: "integer", description });

/** The edit tool's schema under a strategy. */
export const editTool = (s: EditStrategy) =>
  fn("edit", s.tool.description, Object.fromEntries(Object.entries(s.tool.properties).map(([k, d]) => [k, str(d)])), s.tool.required);

export const tools = (s: EditStrategy = anchor) => [
  fn("read", s.id === "anchor" ? "Show a file as N:hh|text lines, or list a directory." : "Show a file, or list a directory.", { path: str("File or directory"), offset: int("First line, default 1"), limit: int("Lines, default 400") }, ["path"]),
  editTool(s),
  fn("bash", "Run a shell command and see exit code and output.", { command: str("Command"), timeout: int("Seconds, default 120, max 600") }, ["command"]),
  fn("done", "Finish. The task's checks run; if they fail you keep working.", { summary: str("What you did, one line") }, []),
];

export const TOOLS = tools();

/** What the repair layer needs to know about the edit tool's arguments under a strategy. */
export const editSpec = (s: EditStrategy): EditSpec => ({ required: s.tool.required, known: Object.keys(s.tool.properties), aliases: s.aliases });
