# Does each model need its own edit format?

Tern 0.4 was going to test each model and remember which edit format suits it. This check came first, to
see whether that was worth building.

**Method.** 20 one-line bugs planted in Tern's own source, the same 20 for every format. The model sees the
file and the bug, and fixes it with one edit call. An edit counts only if the file comes back byte for byte.
One try per item, temperature 0.2.

**Rule, set before the hosted models ran.** Build profiles only if, on some model, another format beats
find-and-replace (exact McNemar test on the pairs, p below 0.05).

## Result: no. Find-and-replace stays the default for every model

Correct edits out of 20, with 95% Wilson intervals, and output tokens per edit:

| Model | Find-and-replace | Whole file | Line anchors |
|---|---|---|---|
| Qwen3.5-9B Q4_K_M, local | **20** (84-100%), 279 | **20** (84-100%), 1,448 | 1 (1-24%), 316 |
| Laguna XS 2.1, NVIDIA | **20** (84-100%), 108 | 15 (53-89%), 868 | 0 (0-16%), 96 |
| Nemotron 3.5 Lightning 30B, NVIDIA | **17** (64-95%), 1,158 | 12 (39-78%), 2,252 | 2 (3-30%), 1,021 |
| Nemotron 3.5 Bolt E4B, NVIDIA | 7 (18-57%), 67 | **12** (39-78%), 1,032 | 1 (1-24%), 72 |

- On Bolt E4B, whole file did better, but not clearly (right alone on 8 items, against 3; p = 0.23). 8 of its
  13 find-and-replace failures were malformed calls. When 4 of those items were sent again, all 4 came back
  from NVIDIA's server with empty arguments, so that score is partly the server's.
- Whole-file writes were sometimes only the changed function, which would have deleted the rest of the
  file. Tern now refuses a whole-file write that leaves less than half of an existing file's lines. These
  runs were made before that.

**Limits.** 20 items can only show large differences. These are single edits where the prompt names the bug,
not whole tasks, and the files are TypeScript from one project.

    node --experimental-strip-types bench/fit/paired-check.ts --provider nvidia --model <id> --out <file>
    node --experimental-strip-types bench/fit/paired-check.ts --summary --out bench/fit/results/<file>
