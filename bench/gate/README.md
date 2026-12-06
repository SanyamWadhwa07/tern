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
