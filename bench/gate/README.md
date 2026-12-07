# Does the gate on "done" help?

Written and committed before the first trial. `tasks.mjs` and `gate.mjs` do not change during the run.

**Question.** When a small model says "done", how often is it wrong, and how many of those tasks does
Tern's gate turn into solved ones?

**Design.** A plain loop stops at the model's first "done". Tern runs the project's visible tests and,
if they fail, sends the output back. Up to that first claim the two are the same run, so each trial
measures both: the files are copied at the first claim (the plain loop's result), the gate carries on,
and both copies are graded with hidden tests the model never sees. A trial with no claim counts the
same for both.

- **Tasks:** 12 small JavaScript tasks written for this, each with visible tests and stricter hidden
  ones. Every hidden case follows from the request. No task is dropped or changed after a trial.
- **Trials:** 3 rounds of all 12, in order. No new round starts after 4 hours. Stopping depends on the
  clock, never on results.
- **Model:** Qwen3.5-9B Q4_K_M, llama.cpp b13019, RTX 2050 with 4 GB, temperature 0.3, thinking capped
  at 1,024 tokens, at most 2,048 per reply, 25 turns and 10 minutes per trial.
- **Prompt:** Tern's, minus the sentence saying that done runs the checks, for both sides.

**Measures.** Tasks solved (exact McNemar test on the pairs) and false done: claims the hidden tests do
not support, as a share of first claims (plain) and of accepted claims (Tern).

**Limits, known in advance**

- The gate can only send back work that fails a visible test, so it can hardly lose by design. The
  result is how much it gains, not whether it wins.
- The tasks are ours, small, and come with tests. This is not a public benchmark.
- Three trials of one task are not independent, so the intervals are narrower than they should be.
- It tests the gate only, not repair, anchored edits, the budget guard or the scratchpad.

    node bench/gate/gate.mjs validate | run | score

## Result: no gain, stopped at 23 of 36 trials

| | Plain loop | With the gate |
|---|---|---|
| Solved | 12 of 23 (95% CI 33 to 71%) | 12 of 23 (95% CI 33 to 71%) |
| False done | 3 of 15 claims (7 to 45%) | 3 of 15 claims (7 to 45%) |

The gate never sent a claim back. All 3 false claims (`emitter`, `roman` and `paginate`, round 2) passed
the visible tests and failed the hidden ones, which this gate cannot see. The other 8 trials ran out of
time without a claim. Tool-call repair was needed 0 times. Every trial is in [`results.json`](results.json).

**Where this differs from the plan above**

- The run was stopped by choice, not by the 4-hour clock. The logs already showed that the gate had sent
  nothing back, and the project was changing direction. The hidden tests were scored only afterwards.
- It was paused overnight. One interrupted trial was discarded, and the restart began a new 4-hour clock.
- Round 2 has 11 of its 12 tasks, and round 3 never started.

23 trials on 12 small tasks cannot rule out a small gain. In these trials the model never said "done"
while a test it could see was failing.
