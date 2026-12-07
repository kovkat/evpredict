"""Advice en route: the plan of the full version executed by a driver who follows advice (ADVICE=1 in run.ts)
against the same plan without advice. Paired over trips: McNemar exact test for shares, Wilcoxon for time,
bootstrap 95 % CI for differences.
Run: python research/benchmark/advice_stats.py
"""
import glob, json, os
import numpy as np
import pandas as pd
from scipy.stats import binomtest, wilcoxon

R = os.path.join(os.path.dirname(os.path.abspath(__file__)), "results")
rng = np.random.default_rng(0)
files = sorted(glob.glob(os.path.join(R, "trips_advice_seed*.csv")))
d = pd.concat([pd.read_csv(f).assign(seed=f.split("seed")[1][:4]) for f in files])
d["key"] = d.seed + "_" + d.trip.astype(str)
d["completed"] = d.completed.fillna(False).astype(bool)
d["success"] = d.planFound.astype(bool) & d.completed
d["below"] = d.planFound.astype(bool) & d.belowReserve.fillna(False).astype(bool)


def boot(v):
    v = np.asarray(v, float)
    b = [v[rng.integers(0, len(v), len(v))].mean() for _ in range(2000)]
    return [float(np.percentile(b, 2.5)), float(np.percentile(b, 97.5))]


def mcnemar(a, b):
    """a, b: boolean series on the same keys; counts of a only, b only and the exact p"""
    x, y = int((a & ~b).sum()), int((~a & b).sum())
    return x, y, float(binomtest(x, x + y, 0.5).pvalue) if x + y else 1.0


out = {"seeds": int(d.seed.nunique())}
for sc in ["live", "nofeed"]:
    x = d[d.scenario == sc]
    piv = lambda col: x.pivot_table(index="key", columns="planner", values=col, aggfunc="first")
    succ, below, found, t, adv = piv("success").astype(bool), piv("below").astype(bool), piv("planFound").astype(bool), piv("timeH"), piv("advised")
    f = found["full"]
    r = {"trips": int(len(succ)), "plans": int(f.sum()), "advised_trips": int((adv["advice"].fillna(0) > 0).sum())}
    for p in ["full", "advice"]:
        r[p] = {"success_pct": 100 * float(succ[p].mean()), "below_reserve_pct_of_plans": 100 * float(below.loc[f, p].mean()),
                "stranded_pct_of_plans": 100 * float((~succ.loc[f, p]).mean())}
    r["success_diff_pp"] = 100 * float((succ["advice"].astype(float) - succ["full"].astype(float)).mean())
    r["success_ci95"] = [100 * v for v in boot(succ["advice"].astype(float) - succ["full"].astype(float))]
    r["only_full_succeeded"], r["only_advice_succeeded"], r["success_mcnemar_p"] = mcnemar(succ["full"], succ["advice"])
    db = below.loc[f, "advice"].astype(float) - below.loc[f, "full"].astype(float)
    r["below_diff_pp"] = 100 * float(db.mean()); r["below_ci95"] = [100 * v for v in boot(db)]
    r["only_full_below"], r["only_advice_below"], r["below_mcnemar_p"] = mcnemar(below.loc[f, "full"], below.loc[f, "advice"])
    ok = succ["full"] & succ["advice"]
    dt = (t.loc[ok, "advice"] - t.loc[ok, "full"]) * 60
    r["time_diff_min_mean"] = float(dt.mean()); r["time_wilcoxon_p"] = float(wilcoxon(dt[dt != 0]).pvalue) if (dt != 0).sum() > 10 else None
    a = ok & (adv["advice"].fillna(0) > 0)
    r["time_diff_min_mean_advised"] = float(((t.loc[a, "advice"] - t.loc[a, "full"]) * 60).mean())
    out[sc] = r

json.dump(out, open(os.path.join(R, "advice_stats.json"), "w"), ensure_ascii=False, indent=1)
print(json.dumps(out, ensure_ascii=False, indent=1))
