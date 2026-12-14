"""sigma_0 and lambda from real trips (VED and Shanghai) instead of synthetic drivers.
sigma_0: conformal 0.9 bound of actual / (model * k) over the first 10 trips of every vehicle, when the app has no history yet.
lambda: one-step-ahead MAPE of the road type factors (city / highway) on VED for a grid of lambda; the Shanghai set has no road types.
Run: python3 research/calibration/real_sigma_lambda.py"""
import os, sys, math
import numpy as np
HERE = os.path.dirname(os.path.abspath(__file__)); VED = os.path.join(HERE, "..", "ved")
sys.path.insert(0, VED); os.environ["HYBRID_QUIET"] = "1"; sys.argv = ["x"]
__file__ = os.path.join(VED, "hybrid_export.py"); exec(open(__file__).read().split("final = XGBRegressor")[0])

def conformal_upper(xs, q):
    xs = np.sort(xs); m = math.ceil(q * (len(xs) + 1))
    return xs[min(m, len(xs)) - 1]

b1 = t.phys.to_numpy(); y = t.energy_kwh.to_numpy()
pred, kseq = np.zeros(len(t)), np.zeros(len(t))
first = np.zeros(len(t), bool)
for veh, idx in t.groupby(t.veh.astype(str)).groups.items():
    pos = np.asarray(idx)
    pred[pos], kseq[pos] = ex.personalize(b1[pos], y[pos])
    first[pos[:10]] = True
ok = y >= 0.3
for name, sel in [("VED", (t.dataset == "VED").to_numpy()), ("ETS", (t.dataset == "ETS").to_numpy()), ("all", np.ones(len(t), bool))]:
    r = (y / pred)[sel & first & ok]
    print(f"sigma_0 {name}: n={len(r)}, conformal q0.9 = {conformal_upper(r, 0.9):.3f}, share covered by 1.32 = {np.mean(r <= 1.32):.3f}")

# lambda on VED: energy of each road type part in proportion to its distance share
v = t[(t.dataset == "VED").to_numpy()].reset_index(drop=True)
vb, vy = v.phys.to_numpy(), v.energy_kwh.to_numpy()
sh = np.nan_to_num(v.share_highway.to_numpy())
parts = np.stack([vb * (1 - sh), vb * sh], axis=1)        # city, highway
def fit(Mp, ap, kg, lam):
    if len(ap) == 0: return np.array([kg, kg])
    A = Mp.T @ Mp; b = Mp.T @ ap
    scale = np.maximum(np.diag(A), 1e-6) / len(ap)
    A = A + np.diag(lam * scale); b = b + lam * scale * kg
    try: k = np.linalg.solve(A, b)
    except np.linalg.LinAlgError: k = np.array([kg, kg])
    return np.clip(np.where(np.isfinite(k), k, kg), 0.5, 2.0)
res = {}
for lam in [0, 8, 32, 64, 128, 192, 256, 384, 512, 1024, 1e9]:
    err = []
    for veh, idx in v.groupby(v.veh.astype(str)).groups.items():
        pos = np.asarray(idx); kp, ks = ex.personalize(vb[pos], vy[pos])
        for j in range(1, len(pos)):
            if vy[pos[j]] < 0.3: continue
            k = fit(parts[pos[:j]], vy[pos[:j]], ks[j], lam)
            err.append(abs(parts[pos[j]] @ k - vy[pos[j]]) / vy[pos[j]] * 100)
    res[lam] = np.mean(err)
    print(f"lambda {lam:g}: one-step MAPE {res[lam]:.3f} % (n={len(err)})")
best = min(res, key=res.get); print("best lambda:", best)
