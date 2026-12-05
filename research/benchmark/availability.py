"""Experiment: the real share of working places differs from the planner's estimate.
The world uses A = 0.60 / 0.70 / 0.85 / 0.95, the planner keeps the registry value 0.773.
Reads summary_wa*_seed*.json and summary_seed*.json (A = 0.773), writes results/availability.csv.
Run: python research/benchmark/availability.py
"""
import glob, json, os
import pandas as pd

R = os.path.join(os.path.dirname(__file__), "results")
rows = []
for a, pat in [(0.6, "wa600"), (0.7, "wa700"), (0.773, None), (0.85, "wa850"), (0.95, "wa950")]:
    files = sorted(glob.glob(os.path.join(R, f"summary_{pat}_seed*.json" if pat else "summary_seed*.json")))
    for f in files:
        for r in json.load(open(f)):
            rows.append(dict(world_A=a, seed=f[-9:-5], **r))
d = pd.DataFrame(rows)
cols = ["successPct", "strandedPct", "failedStationsPerTrip", "replansPerTrip", "meanStops"]
t = d[d.planner.isin(["baseline", "full"])].groupby(["scenario", "world_A", "planner"])[cols].mean().round(2)
t["seeds"] = d[d.planner.isin(["baseline", "full"])].groupby(["scenario", "world_A", "planner"]).seed.nunique()
t.to_csv(os.path.join(R, "availability.csv"))
print(t.to_string())
