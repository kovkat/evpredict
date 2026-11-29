"""Experiment 3: station queues and outages (research/benchmark/queue_experiment.sh).
Per load u, outage share s and station scenario: success, stranding, queue wait, trip time,
arrival time error. The queue-aware planner (queue) vs full on the same trips: McNemar exact test and
bootstrap CI for success, Wilcoxon for the time error on trips completed by both.
  python -I research/benchmark/queue_stats.py -> results/queue/queue_stats.json, queue_table.md
"""
import glob, json, os, re
import numpy as np
import pandas as pd
from scipy.stats import binomtest, wilcoxon

R = os.path.join(os.path.dirname(__file__), "results", "queue")
LEVELS = json.load(open(os.path.join(os.path.dirname(__file__), "..", "params", "results", "queue_uk.json")))["utilisation"]
LOAD = {"0.0": 0.0, "0": LEVELS["mean"], "1": LEVELS["q90"], "2": LEVELS["max"]}
NAME = {"0.0": "без черг", "0": "низька", "1": "висока", "2": "дуже висока"}
rng = np.random.default_rng(0)

def boot(a, b, n=5000):
    diff = (b.astype(float) - a.astype(float)).to_numpy()
    m = diff[rng.integers(0, len(diff), (n, len(diff)))].mean(axis=1) * 100
    return [round(float(np.percentile(m, 2.5)), 2), round(float(np.percentile(m, 97.5)), 2)]

frames = []
for f in glob.glob(os.path.join(R, "trips_q*_o*_seed*.csv")):
    q, o, seed = re.search(r"trips_q([0-9.]+)_o(\d+)_seed(\d+)", f).groups()
    frames.append(pd.read_csv(f).assign(q=q, outage=int(o), seed=seed))
d = pd.concat(frames)
d["key"] = d.seed + "_" + d.trip.astype(str)
d["completed"] = d.completed.fillna(False).astype(bool)
d["success"] = d.planFound.astype(bool) & d.completed

out, lines = [], []
for (q, o, sc), x in d.groupby(["q", "outage", "scenario"]):
    piv = lambda col: x.pivot_table(index="key", columns="planner", values=col, aggfunc="first")
    succ, comp, eta = piv("success").astype(bool), piv("completed"), piv("etaErrorMin")
    row = dict(load=q, loadName=NAME[q], u=LOAD[q], outagePct=o, scenario=sc, trips=int(len(succ)))
    for p in ["baseline", "full", "queue"]:
        f = x[(x.planner == p) & (x.planFound == True)]
        ok = f[f.completed]
        row[p] = dict(success_pct=round(100 * succ[p].mean(), 2), stranded_pct_of_plans=round(100 * (1 - f.completed.mean()), 2),
                      wait_min=round(60 * f.waitH.fillna(0).mean(), 2) if "waitH" in f else 0.0, time_h=round(ok.timeH.mean(), 3),
                      eta_bias_min=round(ok.etaErrorMin.mean(), 2), eta_abs_min=round(ok.etaErrorMin.abs().mean(), 2))
    a, b = ~succ["full"], ~succ["queue"]
    n_full_only, n_queue_only = int((a & ~b).sum()), int((~a & b).sum())   # failed for only one of the two
    row["fail_only_full"], row["fail_only_queue"] = n_full_only, n_queue_only
    row["mcnemar_p"] = round(binomtest(n_queue_only, n_full_only + n_queue_only, 0.5).pvalue, 4) if n_full_only + n_queue_only else 1.0
    row["success_diff_pp"] = round(100 * (succ["queue"].mean() - succ["full"].mean()), 2)
    row["success_diff_ci95"] = boot(succ["full"], succ["queue"])
    both = comp["full"].fillna(False).astype(bool) & comp["queue"].fillna(False).astype(bool)
    ef, eq = eta.loc[both, "full"], eta.loc[both, "queue"]
    row["common_completed"] = int(both.sum())
    row["eta_bias_full_min"], row["eta_bias_queue_min"] = round(float(ef.mean()), 2), round(float(eq.mean()), 2)
    row["eta_abs_full_min"], row["eta_abs_queue_min"] = round(float(ef.abs().mean()), 2), round(float(eq.abs().mean()), 2)
    row["eta_abs_wilcoxon_p"] = float(wilcoxon(eq.abs(), ef.abs()).pvalue) if (eq.abs() != ef.abs()).any() else 1.0
    out.append(row)

out.sort(key=lambda r: (r["scenario"], r["u"], r["outagePct"]))
os.makedirs(R, exist_ok=True)
json.dump(out, open(os.path.join(R, "queue_stats.json"), "w"), ensure_ascii=False, indent=1)
fmt = lambda v: f"{v:.1f}".replace(".", ",").replace("-", "−")
for sc in ["informative", "random"]:
    lines += [f"\n### {sc}\n", "| Завантаженість | Відключено | Успішні: базовий / full / queue | Очікування full / queue, хв | Зсув оцінки часу full / queue, хв | p (успіх) |",
              "|---|---|---|---|---|---|"]
    for r in [r for r in out if r["scenario"] == sc]:
        lines.append(f"| {r['loadName']} ({fmt(100 * r['u'])} %) | {r['outagePct']} % | {fmt(r['baseline']['success_pct'])} / {fmt(r['full']['success_pct'])} / {fmt(r['queue']['success_pct'])} % "
                     f"| {fmt(r['full']['wait_min'])} / {fmt(r['queue']['wait_min'])} | {fmt(r['eta_bias_full_min'])} / {fmt(r['eta_bias_queue_min'])} | {r['mcnemar_p']:.2f} |")
open(os.path.join(R, "queue_table.md"), "w").write("\n".join(lines) + "\n")
print("\n".join(lines))
