#!/usr/bin/env bash
# Runs Tern on the fixed 20-task Terminal-Bench 2.0 sample (bench/tb2-sample-20.txt), one trial per
# task, one task at a time, against a llama.cpp server on the host. Run from the repo root in WSL:
#   bash bench/run-sample.sh [first-task-number]
# Each task gets a time limit just under its own agent timeout, so Tern stops itself and writes its
# logs before Harbor would kill it.
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:$PATH"
export PYTHONPATH="$PWD${PYTHONPATH:+:$PYTHONPATH}"   # so Harbor can import bench.tern_agent
export TERN_NODE_TARBALL="${TERN_NODE_TARBALL:-/mnt/e/tern-local/node/node-v24.23.0-linux-x64.tar.gz}"
export TERN_BASE_URL="${TERN_BASE_URL:-http://host.docker.internal:8080/v1}"
export TERN_CONTEXT_LIMIT="${TERN_CONTEXT_LIMIT:-26000}"   # the server runs with -c 32768
JOBS="bench/runs/sample-20"
mkdir -p "$JOBS"
start="${1:-1}"
n=0
while read -r task <&3; do   # the list comes on fd 3, so nothing in the loop can read it from stdin
  n=$((n + 1))
  [ "$n" -lt "$start" ] && continue
  # The task's own agent timeout, from Harbor's cached copy of the dataset, minus a margin for setup.
  toml=$(find "$HOME/.cache/harbor" -path "*${task}*" -name task.toml 2>/dev/null | head -1)
  limit=""
  [ -n "$toml" ] && limit=$(awk '/^\[agent\]/{a=1;next} /^\[/{a=0} a && /timeout_sec/{gsub(/[^0-9.]/,"",$0); print int($0); exit}' "$toml")
  export TERN_TIME_LIMIT=$(( ${limit:-900} - 60 ))
  echo "[$n/20] $task  (time limit ${TERN_TIME_LIMIT}s)"
  harbor run -d terminal-bench@2.0 -i "$task" \
    --agent bench.tern_agent:TernAgent -m local/qwen3.5-9b \
    -o "$JOBS" -n 1 >"$JOBS/$task.log" 2>&1 </dev/null   # Harbor reads stdin; without this it eats the task list
  echo "    exit $?  $(grep -hoE '"reward": [0-9.]+' "$JOBS"/*/"$task"__*/result.json 2>/dev/null | tail -1)"
  docker image prune -f >/dev/null 2>&1   # dangling layers only; never the user's own images
done 3< bench/tb2-sample-20.txt
