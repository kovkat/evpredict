"""Does the per-driver model choice make plans safer on real trips?

For every trip after J_sigma = 10 earlier trips of the same vehicle, the planner would reserve
  E_plan = prediction x sigma,  sigma = clip(q_0.9 of earlier actual/prediction ratios divided by k, 1.03, 1.5),
exactly as safetyFromHistory() in lib/energy. Compared: the physics model with k (M1) and the per-driver
choice between M1 and the hybrid (M4a), chosen on earlier trips only. A shortfall is a trip whose actual
energy exceeded the reserved energy; the margin is the reserved energy above the actual one.
Run after hybrid_export.py and research/i3/experiment.ts: python3 research/ved/hybrid_planning.py
"""
import json, math, os, sys
import numpy as np, pandas as pd
from scipy.stats import binomtest
_here = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, _here)
__file__ = os.path.join(_here, "hybrid_export.py")
exec(open(__file__).read().split("final = XGBRegressor")[0])
J, Q, CLIP, ALPHA = 10, 0.9, (1.03, 1.5), 0.2

def upper(xs, q):
    s = np.sort(xs); return s[min(len(s) - 1, math.ceil((len(s) + 1) * q) - 1)]

def run(model, y):
    """model: prediction without k. Returns per-trip k-prediction, sigma (nan before J trips)."""
    k, pred, sig, ratios = 1.0, np.empty_like(y), np.full_like(y, np.nan), []
    for i in range(len(y)):
        pred[i] = model[i] * k
        if len(ratios) >= J: sig[i] = np.clip(upper(np.array(ratios) / k, Q), *CLIP)
        ratios.append(y[i] / model[i])
        k = (1 - ALPHA) * k + ALPHA * float(np.clip(y[i] / model[i], 0.5, 2.0))
    return pred, sig

def vehicle(phys, hyb, y):
    p1, s1 = run(phys, y); p4, s4 = run(hyb, y)
    e1, e4 = np.abs(p1 - y) / y, np.abs(p4 - y) / y
    choose = np.array([i >= J and e4[:i].mean() < e1[:i].mean() for i in range(len(y))])
    pa, sa = np.where(choose, p4, p1), np.where(choose, s4, s1)
    return p1 * s1, pa * sa, choose

def summary(groups):
    plan1, plana, act, ch = [], [], [], []
    for phys, hyb, y in groups:
        a, b, c = vehicle(phys, hyb, y); m = ~np.isnan(a)
        plan1 += list(a[m]); plana += list(b[m]); act += list(y[m]); ch += list(c[m])
    plan1, plana, act = map(np.array, (plan1, plana, act))
    sh1, sha = (act > plan1), (act > plana)
    only1, onlya = int((sh1 & ~sha).sum()), int((sha & ~sh1).sum())
    return {"trips": int(len(act)), "hybridChosenPct": 100 * float(np.mean(ch)),
            "shortfallPct": {"M1": 100 * sh1.mean(), "choice": 100 * sha.mean()},
            "marginPct": {"M1": 100 * float(np.median(plan1 / act - 1)), "choice": 100 * float(np.median(plana / act - 1))},
            "discordant": {"onlyM1": only1, "onlyChoice": onlya},
            "mcnemar_p": float(binomtest(min(only1, onlya), only1 + onlya, 0.5).pvalue) if only1 + onlya else 1.0}

res = {}
for d in DATASETS:
    g = []
    for veh, idx in t[t.dataset == d].groupby(t.veh.astype(str)).groups.items():
        pos = np.asarray(idx); y_ = t.energy_kwh.to_numpy()[pos]
        if len(pos) > J: g.append((b1[pos], m3a[pos], y_))
    res[d] = summary(g)
i3 = pd.read_csv(os.path.join(_here, "..", "i3", "results", "i3_hybrid_trips.csv"))
res["BMW i3"] = summary([(i3.model.to_numpy(), i3.hybrid.to_numpy(), i3.actual.to_numpy())])
json.dump(res, open(os.path.join(_here, "results", "hybrid_planning.json"), "w"), ensure_ascii=False, indent=1)
print(json.dumps(res, ensure_ascii=False, indent=1))
