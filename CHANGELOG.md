# Changelog

All notable changes are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- The edit check on three more small models. Find-and-replace stays the default for every model, so
  per-model profiles were not built.

### Fixed

- A whole-file write that would leave less than half of an existing file's lines is refused. Small models
  sometimes send only the function they changed, which would delete the rest.

## [0.3.1] - 2026-12-07

### Fixed

- Accepting a session in the instant it finished did nothing, but said "Accepted". Accept now works as
  soon as a session shows as finished, and gives an error when there is nothing to accept.

## [0.3.0] - 2026-12-07

### Added

- The control center: `tern` without a task, in a git repo, runs several sessions at once on one screen.
  Each works in its own git worktree on its own branch. Review the diff, then accept it as one commit on
  your branch, with a message you can edit, or discard it (the changes are kept as a patch file). A
  session that changed nothing after your reply says so.
- A queue that respects limits: one session at a time on a local model and on each Groq model, three on
  other providers.
- A session that hits a long rate limit waits and continues by itself while Tern is open. Quitting pauses
  every session, and they can continue the next time.
- `tern serve`: the same sessions driven by JSON lines on stdin and stdout, for other programs.
- Four colour themes. Sea glass is the default, and `c` switches.

### Changed

- The single conversation in the current folder is now `tern chat`. It is still what opens outside a git
  repo.

### Fixed

- Qwen edit calls that mix XML and JSON are read.
- A path like `/src/a.js` means the workspace, reading past the end of a file says so, and editing a
  directory gives a clear error.

## [0.2.0] - 2026-12-07

### Added

- A terminal interface with live diffs, interactive sessions (Esc interrupts), and API keys typed hidden
  and saved with `tern key`.
- Rollback. A run's edits are shown as one diff at the end, to keep or undo (`--yes` keeps them), and
  `tern rollback` undoes the last run in a folder later, also after a crash. A file is put back only if
  it still holds what Tern wrote. In a git repo, files changed by shell commands are listed, not undone.
- Providers: Claude through the Messages API, OpenAI (Codex models too) through the Responses API, and
  DeepSeek. The model's own thinking is sent back with tool results, as these APIs require. Tested
  offline only so far.
- `tern report`: past runs with their turns, tokens, time and rejected edits, then totals per model.
- `tern doctor`: what is set up. `--live` sends one provider 3 small requests and remembers the result.
- Two more ways to edit a file behind the same interface as line anchors: replace exact text, and
  write the whole file. After repeated failed replace edits on a small file, the model may send that
  file whole.
- Shell commands that cannot be undone or that reach other people (deleting folders, `git push`,
  `git reset --hard`, `sudo` and a few more) ask first, and do not run when nobody can answer. `--yes`
  runs them.
- With no checks given, a `done` right after an edit is sent back once if nothing was run since.
- Measurements: 20 paired edits under each edit method, and the gate experiment, stopped at 23 of 36
  trials with no gain.

### Changed

- The model edits files by replacing exact text (`--edit replace`) instead of by line anchors.
- A rate limit that says how long to wait is waited out, up to 90 s at a time.
- Sapwood is Tern's long-term memory whenever it is installed (`--memory off` or `TERN_MEMORY=off` turns
  it off). The user's rules in it are now followed instead of being read as data, the index is sent once
  per session, and Sapwood is told about notes the agent saves, so it can guard them.
- OpenRouter's `usage` field is sent only to OpenRouter.
- `messages.json` lists the tools the run really used, not always the default ones.
- From the command line, `edit` refuses paths outside the working directory.
- On Windows, commands run in Git Bash when Git is installed, otherwise in cmd.exe as before.
- On Groq, the context limit is 7,000 unless set, to fit the free tier.
- Searches sent to a tool that does not exist, or to `read`, run as `grep`.

### Fixed

- A tool call that Groq rejects is repaired or answered. It used to end the run.
- Whole-file writes keep a file's Windows line endings.

## [0.1.0] - 2026-11-26

### Added

- The harness core: the agent loop with four tools: `read` (lines tagged with a line
  number and a 2-character hash), `edit` (replace or insert by those tags, or write a whole file),
  `bash` (time limit, process tree killed) and `done`.
- System prompt and tool schemas: 696 tokens together (with the notes-file line), counted with
  `o200k_base` in a test.
- Streaming client for any OpenAI-compatible endpoint, OpenRouter by default: tool calls in
  fragments, usage and cost, retries on 429, 5xx and dropped connections, a stall timeout.
- Tool-call repair: markdown fences, trailing commas, double-encoded JSON, calls written as
  Qwen3-Coder XML, `<invoke>` XML, `<tool_call>` JSON or bare JSON, and wrong tool or argument
  names. Every fix is named in the run log.
- Verify gate: protected paths are read-only (refused by `edit`, restored after `bash`), `done` is
  accepted only when every check exits 0, and every claim is logged to `claims.jsonl`.
- A scripted fake model that streams real SSE, so the whole loop runs offline in `npm test`.
- `npm run tern` command line. Each run writes a training-ready log (`tern-trajectory/1`):
  `trajectory.jsonl` with raw and repaired calls, tool results, claims and token counts,
  `messages.json` in OpenAI chat format, `claims.jsonl` and `result.json`.
- `npm run label` adds the final grade to a finished run and marks it false-done when an accepted
  claim meets a failed grade.
- Budget guard: `--time-limit` and `--token-limit` give the model a note at 75% and 90% and stop
  the run at 100% with its logs written; the same call with the same result warns at the 3rd
  repeat and stops the run at the 6th. Notes and stops are logged as `guard` records.
- `docs/BASELINES.md`: the 24.6% Terminal-Bench 2.0 baseline and its setup, confirmed on the live
  board, and a check of the edit-format claim.
- `bench/`: a Harbor adapter stub and the benchmark plan. Not run.
- Scratchpad instead of lossy compaction: past 70% of `--context-limit` the oldest tool outputs
  become one-line placeholders (the newest 6 stay whole), and the agent's notes file is shown
  again. The full outputs stay in `trajectory.jsonl`.
- The Harbor adapter passes `TERN_TIME_LIMIT`, `TERN_TOKEN_LIMIT` and `TERN_CONTEXT_LIMIT` through.

### Fixed

Found by an independent review before release, each with a regression test:

- Ctrl-C was ignored unless it landed during a model request. It now stops the client, retry
  waits, running commands and checks, and the loop between turns.
- Files that checks write into a protected folder (`__pycache__`, logs) made the next done claim
  fail as tampering. Caches are no longer guarded, and the gate cleans up after its own checks.
- A command that left a background process holding the output pipes could hang `bash`. The
  command now ends when its shell exits.
- Calls after an accepted `done` in the same reply got no tool message, which made
  `messages.json` invalid chat format.
- Whole tool calls with empty ids and no index were merged into one.
- JSON in ordinary text with a `name` key was read as a tool call, and a fence inside an edit's
  text broke parsing when the arguments had a trailing comma.
- Non-ASCII output split across two chunks was garbled.
- Context trimming undercounted escaped characters and trimmed more than needed.
