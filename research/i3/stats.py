"""Paired Wilcoxon tests for the BMW i3 check (table 4.8), on absolute percentage errors of each trip,
the same error measure as MAPE in the table.

python3 research/i3/stats.py -> research/i3/results/i3_stats.json
"""
import json, os
import numpy as np
import pandas as pd
from scipy.stats import wilcoxon

HERE = os.path.dirname(os.path.abspath(__file__))
t = pd.read_csv(os.path.join(HERE, "results", "i3_trips.csv"))
ape = {m: (t[m] - t.actual).abs() / t.actual * 100 for m in ["b0", "model", "personal"]}
out = {}
for name, sel in [("all", np.ones(len(t), bool)), ("summer", (t.season == "summer").to_numpy()), ("winter", (t.season == "winter").to_numpy())]:
    r = {"trips": int(sel.sum())}
    for a, b in [("model", "b0"), ("personal", "model")]:
        d = (ape[a] - ape[b])[sel]
        r[f"{a}_vs_{b}"] = {"mape_a": round(float(ape[a][sel].mean()), 2), "mape_b": round(float(ape[b][sel].mean()), 2),
                            "wilcoxon_p": float(wilcoxon(d).pvalue), "share_better": round(float((d < 0).mean()), 3)}
    out[name] = r
json.dump(out, open(os.path.join(HERE, "results", "i3_stats.json"), "w"), indent=1)
print(json.dumps(out, indent=1))
