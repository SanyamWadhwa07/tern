// Shell commands Tern asks about first: ones `tern rollback` cannot undo, or that reach other people.
// A short list of common cases, not a sandbox: a script the agent writes and runs is not inspected.
const git = (rest: string) => new RegExp(String.raw`\bgit\s+(?:-[Cc]\s+\S+\s+|--?\S+\s+)*(?:${rest})`);

const RISKY: [RegExp, string][] = [
  [/\brm\s+(?:-\S+\s+)*(?:-\w*[rR]|--recursive)/, "deletes folders"],
  [/\b(?:rd|rmdir|del|erase)\b[^&|;\n]*\s\/s\b/i, "deletes folders"],
  [/\bRemove-Item\b[^|;\n]*\s-r/i, "deletes folders"],
  [/\bfind\b[^|;\n]*\s-delete\b/, "deletes files"],
  [git(String.raw`reset\s[^&|;\n]*--hard|clean\s+(?:-\S+\s+)*-\w*f|checkout\s+(?:\S+\s+)?(?:--\s|\.(?:\s|$))|restore\s|stash\s+(?:drop|clear)|branch\s+-D`), "throws away work in git"],
  [git(String.raw`push\b`), "pushes to a remote"],
  [/\b(?:npm|pnpm|yarn|cargo)\s+publish\b|\btwine\s+upload\b/, "publishes a package"],
  [/\bgh\s+(?:pr|issue|release|repo)\s+(?:create|comment|review|merge|close|edit|delete)\b/, "changes something on GitHub"],
  [/\b(?:curl|wget|irm|iwr)\b[^;\n]*\|\s*(?:sudo\s+)?(?:(?:ba|z)?sh|iex|python3?|node)\b/i, "runs a script from the internet"],
  [/\bsudo\s/, "runs as administrator"],
  [/\bmkfs\b|\bdd\s[^|;\n]*\bof=|\bformat\s+[a-z]:|\b(?:shutdown|reboot)\b(?!\.)/i, "affects the whole machine"],
];

/** Why a command needs the user's OK, or undefined when it does not. */
export const risk = (command: string): string | undefined => RISKY.find(([re]) => re.test(command))?.[1];
