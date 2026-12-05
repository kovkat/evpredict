"""Share of trips whose plan changed at all, for each parameter in sensitivity_full.py.
"Changed" means any field of the full-planner trip row differs from the baseline run
(default parameter values), except planMs (measured search time, not deterministic).
Run after sensitivity_full.py: python research/benchmark/sensitivity_changed.py
"""
import os
import numpy as np
import pandas as pd

R = os.path.join(os.path.dirname(__file__), "results")
SEEDS = [2026, 2027, 2028]
PARAMS = ["meanDowntimeH", "corridorStepsKm", "corridorAlongMarginKm", "highwayEdgeMinKm", "chargeTargets",
          "minChargeIncrement", "socTolerance", "minWorkProb", "failurePenaltyH", "stationArrivalReserve",
          "connectMinutes", "replanDeviation", "maxReplans"]
EXCLUDE = {"planner", "planMs"}


def load(folder):
    fs = [os.path.join(folder, f"trips_seed{s}.csv") for s in SEEDS]
    return pd.concat([pd.read_csv(f).assign(seed=s) for f, s in zip(fs, SEEDS)])


base = load(R)
base_full = base[base.planner == "full"].set_index(["seed", "trip", "scenario"]).sort_index()
compare_cols = [c for c in base_full.columns if c not in EXCLUDE]

rows = []
for pid in PARAMS:
    for level in ["lo", "hi"]:
        d = load(os.path.join(R, "sens", f"{pid}_{level}"))
        x = d[d.planner == "full"].set_index(["seed", "trip", "scenario"]).sort_index()
        common = base_full.index.intersection(x.index)
        b, y = base_full.loc[common, compare_cols], x.loc[common, compare_cols]
        diff = np.zeros(len(common), dtype=bool)
        for c in compare_cols:
            bc, yc = b[c], y[c]
            if bc.dtype.kind in "fc" or yc.dtype.kind in "fc":
                bn, yn = pd.to_numeric(bc, errors="coerce"), pd.to_numeric(yc, errors="coerce")
                d_ = (bn.isna() != yn.isna()) | ((bn.notna() & yn.notna()) & (np.abs(bn - yn) > 1e-6))
            else:
                d_ = bc.astype(str).fillna("") != yc.astype(str).fillna("")
            diff |= d_.to_numpy()
        rows.append(dict(param=pid, level=level, changed_pct=round(100 * diff.mean(), 1), n=len(common)))
out = pd.DataFrame(rows)
out.to_csv(os.path.join(R, "sensitivity_changed.csv"), index=False)
print(out.pivot(index="param", columns="level", values="changed_pct").to_string())
