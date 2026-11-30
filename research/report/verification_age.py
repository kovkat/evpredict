"""Days since the last check of each DC station in the Open Charge Map snapshot.

python3 research/report/verification_age.py
"""
import json
import statistics
from datetime import datetime, timezone
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parents[2]
SNAPSHOT = datetime(2026, 10, 10, tzinfo=timezone.utc)

stations = json.loads((ROOT / "research/stations/data/ua_stations.json").read_text())
dc = [s for s in stations if s["dc"]]
days = [(SNAPSHOT - datetime.fromisoformat(s["lastVerified"].replace("Z", "+00:00"))).days for s in dc]
years = [d / 365.25 for d in days]

print(f"DC stations: {len(dc)}, median {statistics.median(days):.0f} days")
for limit in (365, 730):
    n = sum(d <= limit for d in days)
    print(f"checked within {limit} days: {n} ({100 * n / len(dc):.1f} %)")

plt.rcParams.update({"font.family": "Liberation Serif", "font.size": 12})
fig, ax = plt.subplots(figsize=(6.5, 3.6), dpi=200)
ax.hist(years, bins=[i / 2 for i in range(0, 16)], color="#4a4a4a", edgecolor="white")
med = statistics.median(years)
ax.axvline(med, color="black", linestyle="--", linewidth=1)
ax.text(med + 0.08, ax.get_ylim()[1] * 0.92, f"медіана {statistics.median(days):.0f} днів", fontsize=11)
ax.set_xlabel("Давність останньої перевірки на 10.10.2026, роки")
ax.set_ylabel("Кількість DC-станцій")
ax.spines[["top", "right"]].set_visible(False)
fig.tight_layout()
out = ROOT / "research/results/fig_verification_age.png"
fig.savefig(out)
print(out)
