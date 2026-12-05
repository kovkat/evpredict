"""Sensitivity to the 13 model parameters with no direct source (lib/energy/src/params.ts,
plan: "sensitivity"), each run at a lower and higher value (as in table 3.4 / accepted thesis
values), both informedness scenarios, 3 seeds, 400 trips. Reads summary_seed*.json for the
baseline (accepted values) and writes results/sensitivity_full.csv for table 4.13.
Run: python research/benchmark/sensitivity_full.py (calls run.ts itself, ~20-30 min)
"""
import glob, json, os, subprocess
import pandas as pd

HERE = os.path.dirname(__file__)
ROOT = os.path.join(HERE, "..", "..")
R = os.path.join(HERE, "results")
SEEDS = [2026, 2027, 2028]

PARAMS = {
    "meanDowntimeH":          (36, 108),
    "corridorStepsKm":        ([15, 30, 50], [45, 90, 150]),
    "corridorAlongMarginKm":  (5, 15),
    "highwayEdgeMinKm":       (12.5, 37.5),
    "chargeTargets":          ([0.6, 0.8], [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1]),
    "minChargeIncrement":     (0.025, 0.075),
    "socTolerance":           (0.0025, 0.0075),
    "minWorkProb":            (0.25, 0.75),
    "failurePenaltyH":        (0.375, 1.125),
    "stationArrivalReserve":  (0.05, 0.15),
    "connectMinutes":         (2.5, 7.5),
    "replanDeviation":        (0.025, 0.075),
    "maxReplans":             (1, 5),
}

def run_dir(pid, level):
    return os.path.join(R, "sens", f"{pid}_{level}")

def ensure(pid, level, value):
    out = run_dir(pid, level)
    os.makedirs(out, exist_ok=True)
    for seed in SEEDS:
        if os.path.exists(os.path.join(out, f"summary_seed{seed}.json")):
            continue
        env = dict(os.environ, PARAM_OVERRIDES=json.dumps({pid: value}), OUT=out)
        subprocess.run(["node", "--experimental-strip-types", "--no-warnings",
                         os.path.join(HERE, "run.ts"), "400", str(seed)], env=env, check=True, cwd=ROOT)

def load_summary(out):
    rows = []
    for seed in SEEDS:
        for r in json.load(open(os.path.join(out, f"summary_seed{seed}.json"))):
            rows.append(dict(seed=seed, **r))
    return pd.DataFrame(rows)

base = load_summary(R)
base_full = base[base.planner == "full"].groupby("scenario")[["successPct", "strandedPct", "belowReservePct", "meanTimeH_common"]].mean()

rows = []
for pid, (lo, hi) in PARAMS.items():
    print(pid, flush=True)
    for level, value in [("lo", lo), ("hi", hi)]:
        ensure(pid, level, value)
        d = load_summary(run_dir(pid, level))
        f = d[d.planner == "full"].groupby("scenario")[["successPct", "strandedPct", "belowReservePct", "meanTimeH_common"]].mean()
        for sc in ["live", "nofeed"]:
            b, x = base_full.loc[sc], f.loc[sc]
            rows.append(dict(param=pid, level=level, scenario=sc,
                              success_pct=round(x.successPct, 2), base_success_pct=round(b.successPct, 2),
                              delta_success_pp=round(x.successPct - b.successPct, 2),
                              stranded_pct=round(x.strandedPct, 2), base_stranded_pct=round(b.strandedPct, 2),
                              delta_stranded_pp=round(x.strandedPct - b.strandedPct, 2),
                              below_reserve_pct=round(x.belowReservePct, 2),
                              time_h=round(x.meanTimeH_common, 3), base_time_h=round(b.meanTimeH_common, 3),
                              delta_time_pct=round(100 * (x.meanTimeH_common - b.meanTimeH_common) / b.meanTimeH_common, 1)))
out = pd.DataFrame(rows)
out.to_csv(os.path.join(R, "sensitivity_full.csv"), index=False)
print(out.to_string(index=False))
