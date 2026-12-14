"""Pooled results of research/recommend/run.ts over seeds: McNemar for success, bootstrap for time saved."""
import csv, glob, json, os, random, sys
from math import comb

here = os.path.dirname(os.path.abspath(__file__))
res = os.path.join(here, "results")


def mcnemar_exact(b, c):
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    return min(1.0, 2 * sum(comb(n, i) for i in range(k + 1)) / 2 ** n)


def boot_ci(xs, n=10000, seed=1):
    r = random.Random(seed)
    m = sorted(sum(r.choice(xs) for _ in xs) / len(xs) for _ in range(n))
    return m[int(0.025 * n)], m[int(0.975 * n)]


def load(tag):
    rows = []
    for f in sorted(glob.glob(os.path.join(res, f"trips_{tag}seed*.csv"))):
        seed = f.split("seed")[-1].split(".")[0]
        for r in csv.DictReader(open(f)):
            r["seed"] = seed
            rows.append(r)
    return rows


def t(x):
    return x == "true"


out = {}
for tag in ["soc40-90_", "q2_o25_soc40-90_"]:
    rows = load(tag)
    if not rows:
        continue
    first = [r for r in rows if r["rank"] in ("0", "")]
    reach = [r for r in first if r["goal"] == "reach"]
    rec = [r for r in reach if r["recId"]]
    b = sum(1 for r in rec if t(r["followedCompleted"]) and not t(r["asIsCompleted"]))
    c = sum(1 for r in rec if t(r["asIsCompleted"]) and not t(r["followedCompleted"]))
    s = {
        "trips": len(first),
        "reachPct": round(100 * len(reach) / len(first), 1),
        "reachWithRecPct": round(100 * len(rec) / max(len(reach), 1), 1),
        "firstByAction": {a: sum(1 for r in rec if r["recId"] == a) for a in ["route-speed", "start-soc", "departure"]},
        "asIsSuccessPct": round(100 * sum(t(r["asIsCompleted"]) for r in rec) / len(rec), 1),
        "followedSuccessPct": round(100 * sum(t(r["followedCompleted"]) for r in rec) / len(rec), 1),
        "asIsBelowReservePct": round(100 * sum(t(r["asIsBelowReserve"]) for r in rec) / len(rec), 1),
        "followedBelowReservePct": round(100 * sum(t(r["followedBelowReserve"]) for r in rec) / len(rec), 1),
        "mcnemar": {"onlyFollowed": b, "onlyAsIs": c, "p": mcnemar_exact(b, c)},
        "extraPlannedMin": round(sum(float(r["recPlannedMin"]) - float(r["plannedMin"]) for r in rec if r["found"] == "true") / max(1, sum(r["found"] == "true" for r in rec)), 1),
        "faster": {},
    }
    for a in ["route-speed", "start-soc", "departure"]:
        rs = [r for r in rows if r["goal"] == "faster" and r["recId"] == a]
        both = [r for r in rs if t(r["asIsCompleted"]) and t(r["followedCompleted"])]
        if not rs:
            continue
        act = [(float(r["asIsTimeH"]) - float(r["followedTimeH"])) * 60 for r in both]
        plan = [float(r["plannedMin"]) - float(r["recPlannedMin"]) for r in rs]
        s["faster"][a] = {
            "tripsPct": round(100 * len(rs) / len(first), 1),
            "plannedSavedMin": round(sum(plan) / len(plan), 1),
            "actualSavedMin": round(sum(act) / len(act), 1),
            "actualSavedCI": [round(x, 1) for x in boot_ci(act)],
            "asIsSuccessPct": round(100 * sum(t(r["asIsCompleted"]) for r in rs) / len(rs), 1),
            "followedSuccessPct": round(100 * sum(t(r["followedCompleted"]) for r in rs) / len(rs), 1),
        }
    s["meanRecMs"] = round(sum(float(r["recMs"]) for r in first) / len(first), 1)
    s["p95RecMs"] = sorted(float(r["recMs"]) for r in first)[int(0.95 * len(first))]
    out[tag.rstrip("_") or "base"] = s

json.dump(out, open(os.path.join(res, "summary.json"), "w"), indent=2, ensure_ascii=False)
print(json.dumps(out, indent=2, ensure_ascii=False))
