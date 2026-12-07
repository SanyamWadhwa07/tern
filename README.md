<h1 align="center">Tern</h1>

<p align="center">
  <strong>A terminal coding agent built for small open models.</strong><br>
  Four tools, 657 tokens before the task, and a gate that checks every "done".
</p>

<p align="center">
  <a href="#run-it">Run it</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#results">Results</a> ·
  <a href="docs/BASELINES.md">Baselines</a>
</p>

<p align="center">
  <a href="https://github.com/SanyamWadhwa07/tern/actions/workflows/test.yml"><img src="https://github.com/SanyamWadhwa07/tern/actions/workflows/test.yml/badge.svg" alt="tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-000000" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/node-22.16%2B,_no_build_step-000000" alt="Node 22.16+, no build step">
  <img src="https://img.shields.io/badge/runtime_dependencies-0-000000" alt="no runtime dependencies">
</p>

Coding agents are built and tuned for frontier models. Open-weight models of 35B or smaller lose
points to the harness itself: long system prompts, tool calls and edits in a format the model fumbles,
and "done" taken on the model's word.

Tern is a harness for those models, and it reports what each part is worth when measured, including
the parts that turned out to add nothing (see [Results](#results)).

**Status:** version 0.2.0 is released ([changes](CHANGELOG.md)). The [control center](#several-sessions-at-once)
is on `main` and will be 0.3.

## Run it

Needs Node.js 22.16 or newer. There is no build step and no runtime dependency. On Windows, commands run
in Git Bash when Git is installed, otherwise in cmd.exe.

```bash
npm install
npm test                 # scripted model, no keys, no network
```

By default Tern talks to a local server (llama.cpp, LM Studio or vLLM) and needs no key:

```bash
npm run tern -- --check "npm test" --protect test/ "Fix the failing date parser in src/dates.ts"
```

For a hosted model, save a key once and pick a provider. Paid providers bill you per call.

```bash
npm run tern -- key groq          # typed hidden, kept in ~/.tern/config.json
npm run tern -- --provider groq --model <model> "..."
```

| Provider | API it speaks |
|---|---|
| `local`, `ollama`, `groq`, `google`, `nvidia`, `openrouter`, `deepseek` | OpenAI-compatible chat |
| `openai` (Codex models too) | OpenAI Responses |
| `anthropic` (an API key, not a Claude subscription) | Anthropic Messages |

`groq` and `nvidia` have run real tasks. `deepseek`, `openai` and `anthropic` are tested offline only, against the event formats in the providers'
docs. Any other OpenAI-compatible server works with `--base-url`.

### Several sessions at once

Without a task, in a git repo, Tern opens a full-screen control center:

```bash
npm run tern -- --cwd <your repo>
```

Type a task and press Enter, then `n` for the next one. `@groq/<model> <task>` picks another model for that
session. Every session works in its own git worktree (under `.tern/` in your repo, which git is told to
ignore) on its own branch, so sessions do not edit the same files. Sessions start from your last commit.

| Key | What it does |
|---|---|
| `d` | show the session's diff |
| `a` | accept: edit the suggested commit message, and Enter makes the work one commit on your current branch |
| `r` | reply, to ask for changes |
| `p` | pause or continue |
| `x` twice | discard; the changes are kept as a patch file in `~/.tern/sessions` |
| `c`, `q` | switch colours, quit (sessions are paused and can continue next time) |

One session runs at a time on a local model and on each Groq model, and up to three on other providers; the
rest wait in a queue. A session that hits a long rate limit continues by itself when the limit clears, while
Tern is open. `tern chat` opens a single conversation that works in the folder directly.

`tern serve` runs the same sessions without a screen, as JSON lines on stdin and stdout, so another program
can be the interface. The commands are listed at the top of [`src/serve.ts`](src/serve.ts).

### Logs

Each run writes its log to `~/.tern/runs/<time>` (or `--log-dir`) in a training-ready format:
every reply with the model's raw output next to the repaired calls, every tool result, every
"done" claim with its checks, and the conversation in OpenAI chat format. The final grade is added
afterwards with `npm run label -- <log-dir> --passed|--failed`. Details:
[docs/TRAJECTORIES.md](docs/TRAJECTORIES.md).

## How it works

<img src="docs/assets/architecture.svg" alt="The task goes to the model; its tool calls pass a repair layer, then run as read, edit or bash; a done call goes to the verify gate, which restores protected files and runs the checks; results and verdicts go back to the model until a claim is accepted" width="100%">

- **A small prompt.** The system prompt is 358 tokens (with the notes-file line the CLI adds) and
  the four tool schemas 299, so 657 before the task (counted with `o200k_base` in a test; Qwen's
  own tokenizer is not measured yet).
- **Calls are repaired in code.** JSON in markdown fences, trailing commas, calls written into the
  text as Qwen3-Coder `<function=...>` XML, `<invoke>` XML or `<tool_call>` JSON, and wrong tool
  or argument names (`cmd` for `command`, `read_file` for `read`) are fixed without asking the
  model again. Each fix is named in the log, so a run can count them. The history keeps the
  repaired form, so the model sees well-formed calls.
- **Three ways to edit a file.** `replace` (the default) sends the exact old text and the new text,
  `whole` rewrites the file, and `anchor` names lines by the tags `read` shows (`12:a3`). Pick one with
  `--edit`. Anchors were Tern 0.1's only format; [a check on a 9B model](#results) changed the default.
  When find-and-replace keeps failing on a small file, even after reading it again, the model may send
  that one file whole.
- **"Done" is a claim, checked.** A `done` call runs the task's checks. If one fails, the model
  gets the output and keeps working. Every claim is logged with its checks, accepted or not.
- **Edits can be undone.** A run ends with one diff to keep or roll back, and `tern rollback` does it
  later, even after a crash. A file you changed since is left alone. Changes made by shell commands are
  listed (in a git repo) but not undone.
- **Risky commands ask first.** Deleting folders, `git push`, `git reset --hard`, `npm publish`, `sudo`
  and a few more wait for your yes, and do not run when nobody can answer. `--yes` skips the question.
  It is a short list of common cases, not a sandbox.
- **Tests are read-only.** Protected paths are snapshotted at the start. `edit` refuses them, and
  any `bash` command that changes them is undone right after it runs, with a note to the model.
- **A budget the model can see.** With `--time-limit` or `--token-limit`, the model gets a note at
  75% and at 90% of the limit (attached to the last tool result), and the run stops at 100% with
  its logs written. The same call giving the same result 3 times gets a "try something else" note;
  6 times stops the run as a loop. The same command with a new result counts as progress.
- **Long-term memory through Sapwood.** When [Sapwood](https://github.com/SanyamWadhwa07/sapwood) is
  installed, Tern shares its memory with Claude Code, Codex and Antigravity: the index once per session,
  the notes that match each task, and new notes saved by the agent. The notes go to whichever model you
  use, hosted ones included; `--memory off` keeps them out.
- **A scratchpad, not compaction.** The agent keeps its plan and findings in a notes file, with
  `edit`. Past 70% of `--context-limit`, the oldest tool outputs become one-line placeholders
  (the newest 6 stay whole while they fit) and the notes are shown again. On Groq the limit is 7,000
  unless you set it, because the free tier takes 7,000 input tokens a minute. No model rewrites the history, so
  nothing is lost silently, and the full outputs stay in the run log.

## Results

**How a small model edits best: find-and-replace.** Qwen3.5-9B (Q4_K_M, on a 4 GB laptop GPU) got the same
20 one-line bugs, planted in Tern's own source, once per edit method:

| Method | Correct | 95% interval | Output tokens per edit |
|---|---|---|---|
| Find-and-replace (`replace`, the default) | 20 of 20 | 84-100% | 279 |
| Whole file (`whole`) | 20 of 20 | 84-100% | 1,448 |
| Line anchors (`anchor`, Tern 0.1's only format) | 1 of 20 | 1-24% | 316 |

All 19 anchor failures were rejected as badly formed. This is one model and single edits where the prompt names
the bug, not whole tasks. The score of every edit is in [`bench/fit/results`](bench/fit/results), and
`node --experimental-strip-types bench/fit/paired-check.ts --summary` prints the totals.

**Terminal-Bench 2.0, Qwen3.5-9B on a 4 GB laptop GPU: 0 of 7 solved, all 7 out of time.** The model
wrote 3 to 5 tokens a second, so the run was stopped; it says more about the laptop than the harness. A
separate pilot solved one task, `kv-store-grpc`, in one try. Details: [`bench/`](bench/README.md).

**The gate on "done": no gain in 23 trials.** With and without the gate, Qwen3.5-9B solved 12 of 23 (95%
CI 33 to 71%). It was wrong in 3 of its 15 "done" claims, and all 3 passed the visible tests, so the gate
had nothing to send back. The run was stopped early, at 23 of 36. Details:
[`bench/gate/`](bench/gate/README.md).

## What is tested

`npm test` runs on Linux, macOS and Windows in CI, with no keys and no network:

- the whole loop on a toy bug fix: a premature "done" is rejected with the failing check's output,
  an edit to the test is refused, a shell command that empties the test is undone, the fix arrives
  as Qwen3-Coder XML and is repaired, and the second claim is accepted
- 15 repair-layer cases: fences, trailing commas, XML and JSON calls in the text, wrong names and types
- anchored reads and edits, stale anchors, Windows line endings
- the streaming client: fragmented tool calls, usage and cost, retries on 429 and 5xx, a stalled
  stream, an error inside the stream
- the run log on disk: the real CLI against a scripted model over local HTTP, then a final label
  that marks the run false-done
- the budget guard: notes at 75% and 90% of a time or token limit, the stop at 100%, and a loop
  stopped at its 6th repeat, both alone and inside the full loop
- the scratchpad: oldest outputs trimmed first, the newest 6 kept, and the agent's notes shown
  again after a trim while the full outputs stay in the log
- one regression test for each of the 8 bugs an independent review found (interrupts, checks
  that write into test folders, background servers, split UTF-8 output, and others)
- sessions: the queue, pause and continue, accept and discard on a real git repo, and the control center
  driven by keyboard
- the prompt budget, and the CLI's refusal to start without a task, a model or a key

## Next

1. **0.3, the control center:** tried with three sessions on two providers (Groq and NVIDIA); next, the release.
2. **0.4, measured profiles:** which edit format suits which model, if a first check shows it matters.
3. **0.5, subagents:** a lead session that hands out sub-tasks, measured against a single agent.

## Name

The npm name `tern` belongs to the [Tern JavaScript analyzer](https://www.npmjs.com/package/tern),
so this package is `tern-agent`.

## License

[MIT](LICENSE)
