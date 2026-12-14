"""Hybrid model for the app: physics model x ML correction learned on VED and Shanghai trips.

The correction uses only what the app knows about a planned trip (mean moving speed,
starts per km, highway share, air temperature, vehicle mass, physics energy per km),
and predicts the ratio actual / physics, so it transfers to trips longer than VED ones.
Checked like experiment.py: GroupKFold by vehicle, then personal factor k on top (M4a).
The model fitted on all trips is exported as a small tree ensemble that lib/energy
evaluates without dependencies.
Run: python3 research/ved/hybrid_export.py
"""
import json, os
import numpy as np
import pandas as pd
from scipy.stats import wilcoxon
from sklearn.model_selection import GroupKFold
from xgboost import XGBRegressor
import experiment as ex  # physics model and trip selection (runs experiment.py once)

HERE = os.path.dirname(__file__)
t = ex.t.copy()
t["dataset"] = "VED"
t["mass_kg"] = t.Generalized_Weight * 0.4536 + 80

# Shanghai trips (Liu, ETS-Data 2023, DOI 10.26599/ETSD.2023.9190020): Roewe E50, 1080 kg.
# The set has no air temperature, stops or road type: the mean minimum battery cell temperature
# stands in for air temperature, stops and highway share are missing (the trees route missing values),
# the physics model takes WLTC city full stops. Energy comes in 1 % SoC steps of 22.4 kWh, so trips
# below 5 % (1.12 kWh) are dropped, as in the app (minSocDropPct).
def load_ets():
    d = pd.read_csv(os.path.join(HERE, "..", "ets", "data", "ets_trips.csv"))
    d.columns = ["energy_kwh", "vid", "dist_km", "hour", "dow", "lon", "lat", "speed_raw", "current", "voltage", "tcell_max", "tcell_min", "duration_min"]
    d["v_mean_moving"] = d.dist_km / (d.duration_min / 60)
    d = d[(d.energy_kwh >= 1.12) & (d.dist_km >= 5) & d.v_mean_moving.between(3, 120) & d.tcell_min.between(-30, 50)
          & d.lat.between(30, 32.5) & d.lon.between(120, 122.5)].copy()
    d["wh_km"] = d.energy_kwh * 1000 / d.dist_km
    d = d[d.wh_km.between(50, 500)]
    d["veh"] = "ets" + d.vid.astype(str)
    d["oat"] = d.tcell_min
    d["stops_per_km"] = ex._city["full_stops_per_km"]
    d["Generalized_Weight"] = (1080 + 80 - 80) / 0.4536
    d["phys"] = d.apply(ex.physics_kwh, axis=1)
    d["stops_per_km"] = np.nan
    d["share_highway"] = np.nan
    d["mass_kg"] = 1160.0
    d["dataset"] = "ETS"
    return d

ets = load_ets()
ETS_N = {"raw": int(len(pd.read_csv(os.path.join(HERE, "..", "ets", "data", "ets_trips.csv")))), "used": int(len(ets)), "vehicles": int(ets.veh.nunique())}
t = pd.concat([t, ets[[c for c in ets.columns if c in t.columns or c in ("dataset",)]]], ignore_index=True)
t["phys_wh_km"] = t.phys * 1000 / t.dist_km
t["ratio"] = t.energy_kwh / t.phys
FEATURES = ["v_mean_moving", "stops_per_km", "share_highway", "oat", "mass_kg", "phys_wh_km"]
RATIO_CLIP = (0.7, 1.4)   # the correction never moves the physics model by more than this
GB = dict(n_estimators=60, max_depth=3, learning_rate=0.1, subsample=0.8, random_state=0, base_score=1.0)

DATASETS = os.environ.get("HYBRID_DATA", "VED,ETS").split(",")
t = t[t.dataset.isin(DATASETS)].reset_index(drop=True)

def per_vehicle_k(base: np.ndarray) -> np.ndarray:
    out = np.zeros(len(t))
    for veh, idx in t.groupby(t.veh.astype(str)).groups.items():
        pos = np.asarray(idx)
        out[pos], _ = ex.personalize(base[pos], t.energy_kwh.to_numpy()[pos])
    return out

pred = np.zeros(len(t))
for tr, te in GroupKFold(n_splits=5).split(t, groups=t.veh.astype(str)):
    a, b = t.iloc[tr], t.iloc[te]
    m = XGBRegressor(**GB).fit(a[FEATURES], a.ratio)
    pred[te] = b.phys * np.clip(m.predict(b[FEATURES]), *RATIO_CLIP)
b1 = t.phys.to_numpy(); m1 = per_vehicle_k(b1); m3a = pred; m4a = per_vehicle_k(m3a)
y = t.energy_kwh.to_numpy()

rng = np.random.default_rng(0)
def cluster_boot(diff, veh, n=2000):
    # trips of the same vehicle are not independent (shared battery, driving style), so the
    # within-vehicle correlation is kept by resampling whole vehicles, not individual trips
    uv = np.unique(veh)
    est = diff.mean()
    boots = [np.concatenate([diff[veh == v] for v in rng.choice(uv, size=len(uv), replace=True)]).mean()
             for _ in range(n)]
    return float(est), [float(x) for x in np.percentile(boots, [2.5, 97.5])]

def block(sel):
    sel = sel & (y >= 0.3)
    ape = lambda p: np.abs(p - y)[sel] / y[sel] * 100
    lg = (t.dist_km.to_numpy() >= 10)[sel]
    veh = t.veh.to_numpy()[sel]
    d_m4a_m1 = ape(m4a) - ape(m1)
    d_m3a_b1 = ape(m3a) - ape(b1)
    mae_m4a_m1, ci_m4a_m1 = cluster_boot(d_m4a_m1, veh)
    mae_m3a_b1, ci_m3a_b1 = cluster_boot(d_m3a_b1, veh)
    return {"trips": int(sel.sum()), "vehicles": int(pd.unique(veh).size),
            "mape": {"B1": ape(b1).mean(), "M1": ape(m1).mean(), "M3a": ape(m3a).mean(), "M4a": ape(m4a).mean()},
            "mapeLong": {"M1": ape(m1)[lg].mean(), "M4a": ape(m4a)[lg].mean()},
            "wilcoxon_M4a_vs_M1": float(wilcoxon(ape(m4a), ape(m1)).pvalue),
            "wilcoxon_M3a_vs_B1": float(wilcoxon(ape(m3a), ape(b1)).pvalue),
            # cluster bootstrap by vehicle: mean MAPE-point difference and its 95 % CI,
            # resampling whole vehicles so within-vehicle correlation survives
            "clusterBoot_M4a_vs_M1": {"mapeDiff": mae_m4a_m1, "ci95": ci_m4a_m1},
            "clusterBoot_M3a_vs_B1": {"mapeDiff": mae_m3a_b1, "ci95": ci_m3a_b1}}

res = {"datasets": DATASETS, "ets": ETS_N, "features": FEATURES, "trees": GB["n_estimators"], "depth": GB["max_depth"], "ratioClip": RATIO_CLIP,
       **{d: block((t.dataset == d).to_numpy()) for d in DATASETS}}

final = XGBRegressor(**GB).fit(t[FEATURES], t.ratio)
trees = [json.loads(s) for s in final.get_booster().get_dump(dump_format="json")]
# check vectors: the TypeScript evaluator must reproduce these ratios
sample = t[FEATURES].iloc[::200].head(12)
checks = [{"x": dict(zip(FEATURES, map(float, r))), "ratio": float(p)}
          for r, p in zip(sample.to_numpy(), final.predict(sample))]
model = {"source": "VED (Oh, LeBlanc, Peng, 2020), electric-only trips, and Shanghai Roewe E50 trips (Liu, ETS-Data, 2023); research/ved/hybrid_export.py",
         "features": FEATURES, "base": float(final.get_params()["base_score"]), "ratioClip": RATIO_CLIP,
         "fluctM2S2PerKm": float(ex.FLUCT),
         "trees": trees, "checks": checks, "metrics": res}
out = os.path.join(HERE, "..", "..", "lib", "energy", "src", "correction-model.ts")
with open(out, "w") as f:
    f.write("// Generated by research/ved/hybrid_export.py, do not edit.\n")
    f.write("import type { CorrectionModel } from \"./correction.ts\";\n")
    f.write("export const CORRECTION_MODEL: CorrectionModel = " + json.dumps(model, ensure_ascii=False, separators=(",", ":")) + ";\n")
json.dump(res, open(os.path.join(HERE, "results", "hybrid_" + "_".join(DATASETS).lower() + ".json"), "w"), ensure_ascii=False, indent=1)
print(json.dumps(res, ensure_ascii=False, indent=1)); print(os.path.getsize(out), "bytes")
