"""Per-seed results and bootstrap CIs for the availability mismatch experiment.
Trips are resampled within each seed (stratified), so seeds are not pooled as one sample.
Run: python research/benchmark/availability_ci.py
"""
import os
import numpy as np
import pandas as pd

R = os.path.join(os.path.dirname(__file__), "results")
TAGS = {0.6: "wa600_", 0.7: "wa700_", 0.773: "", 0.85: "wa850_", 0.95: "wa950_"}
SEEDS = ["2026", "2027", "2028"]
KEYS = ["from", "to", "vehicle", "driver", "tempC"]
rng = np.random.default_rng(0)

def load(a, s):
    d = pd.read_csv(os.path.join(R, f"trips_{TAGS[a]}seed{s}.csv"))
    d["ok"] = d.planFound.astype(bool) & d.completed.fillna(False).astype(bool)
    return d

# 1) the same trips in every variant and scenario
for s in SEEDS:
    ref = load(0.773, s).query("planner == 'full' and scenario == 'live'").set_index("trip")[KEYS]
    for a in TAGS:
        for sc in ["live", "nofeed"]:
            x = load(a, s).query("planner == 'full' and scenario == @sc").set_index("trip")[KEYS]
            assert x.equals(ref), (a, s, sc)
print("same trips in all variants and both scenarios: ok")

# 2) per seed, and pooled with a stratified bootstrap
def boot(vals):  # vals: list over seeds of per-trip arrays; mean over all trips, resampling within seeds
    est = np.mean(np.concatenate(vals)) * 100
    bs = [np.mean(np.concatenate([v[rng.integers(0, len(v), len(v))] for v in vals])) * 100 for _ in range(2000)]
    return est, *np.percentile(bs, [2.5, 97.5])

rows = []
for sc in ["live", "nofeed"]:
    for a in TAGS:
        per, d_base, d_ref = {}, [], []
        for s in SEEDS:
            x = load(a, s).query("scenario == @sc").pivot(index="trip", columns="planner", values="ok")
            r = load(0.773, s).query("scenario == @sc").pivot(index="trip", columns="planner", values="ok")
            per[s] = 100 * x.full.mean()
            d_base.append((x.full.astype(int) - x.baseline.astype(int)).values)
            d_ref.append((x.full.astype(int) - r.full.astype(int)).values)
        e1, l1, h1 = boot(d_base); e2, l2, h2 = boot(d_ref)
        rows.append(dict(scenario=sc, world_A=a, **{f"full_seed{s}": round(v, 1) for s, v in per.items()},
                         full_minus_baseline=round(e1, 1), ci_lo=round(l1, 1), ci_hi=round(h1, 1),
                         full_minus_A0773=round(e2, 1), ci2_lo=round(l2, 1), ci2_hi=round(h2, 1)))
t = pd.DataFrame(rows)
t.to_csv(os.path.join(R, "availability_ci.csv"), index=False)
print(t.to_string(index=False))
