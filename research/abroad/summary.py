"""Summary of the planner benchmark on other charging networks and with Kyiv climate normals.
Reads trips_<tag>_seed*.csv (tag: ua for the base run, pl, de, climnorm) and writes results/abroad_summary.json.
Run after research/benchmark/run.ts with COUNTRY=pl|de or CLIMATE=norm for seeds 2026-2028:
python research/abroad/summary.py
"""
import glob, json, os
import numpy as np
import pandas as pd
from scipy.stats import binomtest, wilcoxon

HERE = os.path.dirname(os.path.abspath(__file__))
R = os.path.join(HERE, "..", "benchmark", "results")
rng = np.random.default_rng(0)


def load(tag):
    pat = "trips_seed*.csv" if tag == "ua" else f"trips_{tag}_seed*.csv"
    files = sorted(glob.glob(os.path.join(R, pat)))
    if len(files) < 3:
        return None
    d = pd.concat([pd.read_csv(f).assign(seed=f.split("seed")[1][:4]) for f in files])
    d["key"] = d.seed + "_" + d.trip.astype(str)
    d["completed"] = d.completed.fillna(False).astype(bool)
    d["success"] = d.planFound.astype(bool) & d.completed
    return d


def mcnemar(a, b):
    """a, b: boolean success series on the same keys; returns (only a failed, only b failed, exact p)"""
    fa, fb = int((~a & b).sum()), int((a & ~b).sum())
    return fa, fb, float(binomtest(fa, fa + fb, 0.5).pvalue) if fa + fb else 1.0


def boot_ci(diff):
    v = diff.to_numpy(float)
    b = [v[rng.integers(0, len(v), len(v))].mean() for _ in range(2000)]
    return [100 * float(np.percentile(b, 2.5)), 100 * float(np.percentile(b, 97.5))]


out = {}
for tag in ["ua", "climnorm", "pl", "de"]:
    d = load(tag)
    if d is None:
        continue
    res = {"seeds": int(d.seed.nunique()), "trips": int(d.key.nunique()),
           "mean_km": float(d.drop_duplicates("key").km.mean()),
           "mean_temp_c": float(d.drop_duplicates("key").tempC.mean()),
           "mean_corridor_stations": float(d[d.planner == "full"].stations.mean())}
    for sc in ["live", "nofeed"]:
        x = d[d.scenario == sc]
        succ = x.pivot_table(index="key", columns="planner", values="success", aggfunc="first").astype(bool)
        tim = x.pivot_table(index="key", columns="planner", values="timeH", aggfunc="first")
        r = {p: 100 * float(succ[p].mean()) for p in ["baseline", "physics", "personal", "full"]}
        r["diff_full_baseline_pp"] = r["full"] - r["baseline"]
        r["diff_ci95"] = boot_ci(succ["full"].astype(float) - succ["baseline"].astype(float))
        r["only_full_failed"], r["only_baseline_failed"], r["mcnemar_p"] = mcnemar(succ["full"], succ["baseline"])
        ok = succ["full"] & succ["baseline"]
        dt = (tim.loc[ok, "full"] - tim.loc[ok, "baseline"]) * 60
        r["time_diff_min"] = float(dt.mean()); r["time_wilcoxon_p"] = float(wilcoxon(dt).pvalue)
        res[sc] = r
        res[sc + "_succ"] = succ["full"]
    a, b = res.pop("live_succ"), res.pop("nofeed_succ")
    res["status_effect_pp"] = res["live"]["full"] - res["nofeed"]["full"]
    res["status_ci95"] = boot_ci(a.astype(float) - b.astype(float))
    _, _, res["status_mcnemar_p"] = mcnemar(a, b)
    out[tag] = res

json.dump(out, open(os.path.join(R, "abroad_summary.json"), "w"), ensure_ascii=False, indent=1)
print(json.dumps(out, ensure_ascii=False, indent=1))
