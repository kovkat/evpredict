#!/usr/bin/env bash
# Reruns all experiments and report scripts
set -euo pipefail
cd "$(dirname "$0")/.."
NODE="node --experimental-strip-types --no-warnings"

python3 research/params/wltc.py > /dev/null
python3 -I research/params/vehicle_specs.py > /dev/null
python3 -I research/params/queue_uk.py > /dev/null
$NODE research/params/circuity.ts > /dev/null
python3 research/params/dc_power.py > /dev/null
python3 research/params/hvac_fit.py > /dev/null
$NODE research/params/wltc_check.ts > /dev/null
$NODE research/params/physics_sensitivity.ts > /dev/null
# research/params/oed_vehicles.py needs ev-data.json (see docstring)

$NODE research/calibration/run.ts > /dev/null
python3 research/calibration/ved_check.py > /dev/null
$NODE research/synthetic/run.ts
python3 research/ved/experiment.py
python3 research/ved/hybrid_export.py > /dev/null
python3 research/params/ved_bias.py > /dev/null

for seed in 2026 2027 2028; do
  $NODE research/benchmark/run.ts 400 $seed
  $NODE research/benchmark/run.ts 400 $seed 0.15
  for tf in 0 1.5 3; do TF=$tf $NODE research/benchmark/run.ts 400 $seed; done
  WORLD=ua $NODE research/benchmark/run.ts 400 $seed
  CORRIDOR=fixed $NODE research/benchmark/run.ts 400 $seed
  for a in 0.6 0.7 0.85 0.95; do WORLD_A=$a $NODE research/benchmark/run.ts 400 $seed; done
done
python3 research/benchmark/report.py
python3 research/benchmark/stats.py
python3 research/benchmark/sensitivity.py
python3 research/benchmark/weather_stats.py
python3 research/benchmark/corridor.py
python3 research/benchmark/availability.py
python3 research/benchmark/availability_ci.py
# sensitivity to the 13 parameters without a direct source, table 4.13 (~45 min, runs its own trips)
python3 research/benchmark/sensitivity_full.py
python3 research/benchmark/sensitivity_changed.py
# queues and outages (~30 min)
bash research/benchmark/queue_experiment.sh > /dev/null

# recommendations: following them vs not, without and with queues and outages
for seed in 2026 2027 2028; do
  $NODE research/recommend/run.ts 400 $seed > /dev/null
  QUEUE=2 OUTAGE=0.25 $NODE research/recommend/run.ts 400 $seed > /dev/null
done
python3 research/recommend/summary.py > /dev/null

# BMW i3 trips (needs research/i3/data/raw from IEEE DataPort, DOI 10.21227/6jr9-5235)
[ -d research/i3/data/raw ] && python3 research/i3/prepare.py
$NODE research/i3/experiment.ts > /dev/null

$NODE research/report/numbers.ts
$NODE research/report/fewer_stops.ts > research/report/fewer_stops.txt
$NODE research/report/params_table.ts
# sensitivity analysis (~1 h on 2 cores)
python3 research/sensitivity/run.py 2
python3 research/ved/hybrid_auto.py > research/ved/results/hybrid_auto.txt
python3 research/ved/hybrid_planning.py > /dev/null
