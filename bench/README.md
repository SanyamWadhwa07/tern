# Benchmarks

## Terminal-Bench 2.0 on a laptop: stopped, not a fair comparison

On 6 December 2026 Tern ran with Qwen3.5-9B (Q4_K_M, llama.cpp, RTX 2050 with 4 GB) through
[Harbor](https://github.com/harbor-framework/harbor) 0.28.0.

- **Pilot:** `kv-store-grpc`, one trial, solved in 18 turns. little-coder solved it in 3 of 5.
- **Sample:** the first 7 of a fixed random 20 tasks ([tb2-sample-20.txt](tb2-sample-20.txt)), one trial
  each. **0 of 7 solved. All 7 ran out of time**, so the run was stopped.

The cause is speed. The model wrote 3 to 5 tokens a second here, so a 15-minute task allows roughly
3,000 tokens of output. Six of the 7 had short replies throughout; one lost its time to a 3,356-token
reply. little-coder finished 445 trials in 26 hours on a faster GPU.

The sample was also too small to settle anything. little-coder solved 5 of 100 trials on those 20 tasks,
so one trial each could only have shown a very large difference.

Across these 8 trials and one local run (145 replies, 153 tool calls) the model needed **0 tool-call
repairs**: llama.cpp's own parser delivered every call intact. Repair is still untested on a setup that
needs it.

Files: `tern_agent.py` (Harbor adapter), `run-sample.sh`, `score.mjs`, `results-sample-20.json`, and
`little-coder-qwen3.5-9b-per-task.json`, from the
[public leaderboard data](https://huggingface.co/datasets/harborframework/terminal-bench-2-leaderboard/tree/main/submissions/terminal-bench/2.0/little-coder__qwen3.5-9b).

## The gate on "done"

A smaller experiment this laptop can run: [gate/](gate/README.md).
