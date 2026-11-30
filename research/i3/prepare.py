"""BMW i3 (60 Ah) real driving trips: per-trip features for the physics model.

Source: Steinstraeter M., Buberger J., Trifonov D. Battery and Heating Data in Real Driving Cycles.
IEEE DataPort, 2020. DOI 10.21227/6jr9-5235, CC BY 4.0. 70 trips around Munich (A: summer 2019, B: winter 2019/20).
Download "Measurement Data.zip" and unpack the CSV files into research/i3/data/raw.

Each trip is split into the road types of the app by speed (city < 60, suburban 60-90, highway > 90 km/h).
For every part: distance, mean moving speed and the equivalent number of accelerations from standstill
per km, n = PKE * 1000 / v^2 (the same definition as research/params/wltc.py).
Battery energy = -integral of U * I dt (discharge current is negative).

Run: python3 research/i3/prepare.py -> research/i3/data/i3_trips.csv
"""
import pathlib
import numpy as np
import pandas as pd

HERE = pathlib.Path(__file__).parent
RAW = HERE / "data" / "raw"
BANDS = {"city": (0, 60), "suburban": (60, 90), "highway": (90, 1e9)}

overview = pd.read_excel(RAW / "Overview.xlsx")
rows = []
for f in sorted(RAW.glob("Trip*.csv")):
    d = pd.read_csv(f, sep=";", encoding="latin1")
    d.columns = [c.replace("]]]", "]").strip() for c in d.columns]   # TripB38 has a typo in the header
    t = d["Time [s]"].to_numpy()
    dt = np.clip(np.diff(t, append=t[-1]), 0, 1)
    v = d["Velocity [km/h]"].fillna(0).to_numpy() / 3.6
    p = (d["Battery Voltage [V]"] * d["Battery Current [A]"]).to_numpy()
    energy_kwh = -np.nansum(p * dt) / 3.6e6
    dist_km = float(np.sum(v * dt) / 1000)
    # elevation: 1 s means, ignore sub-metre noise
    elev = d["Elevation [m]"].interpolate(limit_direction="both").to_numpy()
    step = max(int(round(1 / np.median(np.diff(t)))), 1)
    e1 = pd.Series(elev).rolling(step * 10, center=True, min_periods=1).mean().to_numpy()[::step]
    de = np.diff(e1)
    gain, loss = float(de[de > 0].sum()), float(-de[de < 0].sum())
    temp = float(d["Ambient Temperature [°C]"].mean())
    heat_cols = [c for c in d.columns if c.startswith("Heating Power CAN")]
    ac_cols = [c for c in d.columns if c.startswith("AirCon Power")]
    heating_kw = float(d[heat_cols[0]].fillna(0).mean()) if heat_cols else np.nan
    aircon_kw = float(d[ac_cols[0]].fillna(0).mean()) if ac_cols else np.nan
    kmh = v * 3.6
    parts = {}
    for name, (lo, hi) in BANDS.items():
        m = (kmh >= lo) & (kmh < hi)
        km = float(np.sum(v[m] * dt[m]) / 1000)
        mov = m & (v > 1)
        if km < 0.2 or not mov.any():
            continue
        vm = float(np.sum(v[mov] * dt[mov]) / np.sum(dt[mov]))       # mean moving speed, m/s
        dv2 = np.diff(v ** 2, prepend=v[0] ** 2)
        pke = float(np.sum(np.clip(dv2[m], 0, None)) / (km * 1000))  # positive kinetic energy per metre, m/s^2
        parts[name] = dict(km=km, speedKmh=vm * 3.6, stopsPerKm=pke * 1000 / vm ** 2)
    trip = f.stem
    ov = overview[overview["Trip"] == trip].iloc[0]
    rows.append(dict(trip=trip, season="summer" if trip.startswith("TripA") else "winter", date=str(ov["Date"]),
                     dist_km=dist_km, duration_min=(t[-1] - t[0]) / 60, energy_kwh=energy_kwh,
                     temp_c=temp, gain_m=gain, loss_m=loss, heating_kw=heating_kw, aircon_kw=aircon_kw,
                     soc_start=float(ov["Battery State of Charge (Start)"]), soc_end=float(ov["Battery State of Charge (End)"]),
                     **{f"{k}_{q}": parts.get(k, {}).get(q, 0.0) for k in BANDS for q in ("km", "speedKmh", "stopsPerKm")}))
out = HERE / "data" / "i3_trips.csv"
pd.DataFrame(rows).sort_values("date").to_csv(out, index=False)
print(f"{len(rows)} trips -> {out}")
