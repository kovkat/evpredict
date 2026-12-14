"""Join partial benchmark runs (run.ts with TRIPS=a-b) into trips_<tag>seed<seed>.csv.
python research/benchmark/join_parts.py de_ 2026
"""
import glob, os, sys
import pandas as pd

R = os.path.join(os.path.dirname(os.path.abspath(__file__)), "results")
tag, seed = sys.argv[1], sys.argv[2]
parts = sorted(glob.glob(os.path.join(R, f"trips_{tag}seed{seed}_part*.csv")), key=lambda f: int(f.rsplit("part", 1)[1][:-4]))
d = pd.concat([pd.read_csv(f) for f in parts]).sort_values(["trip", "scenario"], kind="stable")
d.to_csv(os.path.join(R, f"trips_{tag}seed{seed}.csv"), index=False)
for f in parts:
    os.remove(f)
print(len(parts), "parts,", d.trip.nunique(), "trips")
