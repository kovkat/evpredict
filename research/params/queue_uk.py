"""Queue parameters for DC charging stations from UK local authority rapid chargepoint sessions, 2017.

Data: Department for Transport, Electric Chargepoint Analysis 2017: Local Authority Rapids, raw data (revised),
Open Government Licence v3.0. 237 rapid (50 kW DC) chargepoints, 27 local authorities, 108 746 sessions.
  https://www.gov.uk/government/statistics/electric-chargepoint-analysis-2017-local-authority-rapids
  data/uk_rapids_2017.csv.gz = electric-chargepoint-analysis-2017-raw-rapids-data.csv (sha256 466c9b55...3568), gzip

No open session data exist for Ukrainian operators, so only quantities that describe charging behaviour are taken:
  - service time: plug-in duration (the chargepoint is occupied for the whole plug-in time); sessions longer than
    CAP_MIN are cars left plugged in (1 % of sessions) and are excluded; mean and squared coefficient of variation
    feed the M/G/c waiting time (Allen-Cunneen approximation);
  - hourly occupancy profile: share of time a chargepoint is occupied in each clock hour, divided by its daily mean;
  - utilisation levels of chargepoints (share of time occupied): mean, 90th percentile and maximum over devices with
    at least MIN_DAYS of data – used as load scenarios, the level for Ukraine is unknown;
  - session start hour shares – departure hours of benchmark trips.
  python -I research/params/queue_uk.py   ->  research/params/results/queue_uk.json
"""
import csv, datetime as dt, gzip, hashlib, json, pathlib, statistics as st
from collections import defaultdict

HERE = pathlib.Path(__file__).parent
CAP_MIN = 180          # max plug-in time used as service time, min
MIN_DAYS = 60          # devices observed for a shorter span are not used for utilisation

raw = gzip.open(HERE / "data" / "uk_rapids_2017.csv.gz", "rb").read()
rows = list(csv.DictReader(raw.decode("utf-8").splitlines()))

dur_all = sorted(float(r["PluginDuration"]) for r in rows)
def q(xs, p):
    i = (len(xs) - 1) * p; lo = int(i); hi = min(lo + 1, len(xs) - 1)
    return xs[lo] + (xs[hi] - xs[lo]) * (i - lo)

def service(cap):
    s = [x for x in dur_all if x <= cap]
    m = st.mean(s)
    return {"capMin": cap, "share": round(len(s) / len(dur_all), 4), "meanMin": round(m, 2), "cv2": round(st.pvariance(s) / m ** 2, 3)}

busy = defaultdict(lambda: [0.0] * 24); first, last = {}, {}; starts = [0] * 24
for r in rows:
    m = float(r["PluginDuration"])
    if m > CAP_MIN:
        continue
    t = dt.datetime.fromisoformat(r["StartDate"] + " " + r["StartTime"])
    cp, d = r["CPID"], t.date()
    first[cp] = min(first.get(cp, d), d); last[cp] = max(last.get(cp, d), d)
    starts[t.hour] += 1
    cur, left = t, m
    while left > 1e-9:  # occupied minutes split over clock hours
        nxt = cur.replace(minute=0, second=0) + dt.timedelta(hours=1)
        take = min(left, (nxt - cur).total_seconds() / 60)
        busy[cp][cur.hour] += take; left -= take; cur = nxt

util, prof, used = [], [0.0] * 24, 0
for cp, b in busy.items():
    days = (last[cp] - first[cp]).days + 1
    if days < MIN_DAYS:
        continue
    used += 1
    util.append(sum(b) / (days * 1440))
    for h in range(24):
        prof[h] += b[h] / (days * 60)
prof = [p / used for p in prof]
mean_occ = sum(prof) / 24
util.sort()

out = {
    "source": "DfT Electric Chargepoint Analysis 2017: Local Authority Rapids, raw data (revised), OGL v3.0",
    "sha256": hashlib.sha256(raw).hexdigest(),
    "sessions": len(rows), "chargepoints": len({r["CPID"] for r in rows}),
    "pluginMin": {"median": q(dur_all, 0.5), "mean": round(st.mean(dur_all), 2), "q90": q(dur_all, 0.9), "q99": q(dur_all, 0.99)},
    "service": service(CAP_MIN),
    "serviceCapSensitivity": [service(c) for c in (90, 120, 180, 240)],
    "devicesForUtilisation": used, "minDays": MIN_DAYS,
    "utilisation": {"mean": round(st.mean(util), 4), "median": round(q(util, 0.5), 4), "q90": round(q(util, 0.9), 4), "max": round(util[-1], 4)},
    "hourlyOccupancyPct": [round(p * 100, 2) for p in prof],
    "hourlyProfile": [round(p / mean_occ, 3) for p in prof],
    "startShares": [round(s / sum(starts), 4) for s in starts],
}
(HERE / "results" / "queue_uk.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n")
print(f"sessions {out['sessions']}, chargepoints {out['chargepoints']}, service {out['service']}")
print(f"utilisation {out['utilisation']} over {used} devices")
print("profile", out["hourlyProfile"])
