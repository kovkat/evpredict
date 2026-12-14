#!/usr/bin/env bash
# Experiment 3: station queues and outages. Load: none (0.0) or queueLoadLevels index
# (0 mean, 1 90th percentile, 2 max of UK stations); outage share 0 / 0.25 / 0.5;
# 3 seeds × 400 trips. Output: research/benchmark/results/queue, summary: queue_stats.py.
set -e
cd "$(dirname "$0")/../.."
OUT=research/benchmark/results/queue
mkdir -p "$OUT"
jobs=()
for q in 0.0 0 1 2; do for o in 0 0.25 0.5; do for seed in 2026 2027 2028; do
  jobs+=("$q $o $seed")
done; done; done
printf '%s\n' "${jobs[@]}" | xargs -P 2 -L 1 bash -c 'QUEUE=$0 OUTAGE=$1 PLANNERS=baseline,full,queue OUT='"$OUT"' node --experimental-strip-types --no-warnings research/benchmark/run.ts 400 $2 > /dev/null'
python3 -I research/benchmark/queue_stats.py
