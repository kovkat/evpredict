// BMW i3 (60 Ah): physics model and personalization on 67 real trips around Munich.
// Vehicle: BMW Group press kit (mass DIN/EU 1195/1270 kg, Cd 0.29, A 2.38 m2) and 18.8 kWh usable;
// all other parameters are the registry defaults, nothing is fitted to these trips.
// Run after prepare.py: node --experimental-strip-types research/i3/experiment.ts
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import * as E from "../../lib/energy/src/index.ts";

const here = new URL(".", import.meta.url).pathname;
const lines = readFileSync(`${here}data/i3_trips.csv`, "utf8").trim().split("\n");
const head = lines[0].split(",");
const rows = lines.slice(1).map((l) => Object.fromEntries(l.split(",").map((v, i) => [head[i], isNaN(+v) ? v : +v])));

const base = { crr: E.num("rollingResistance"), drivetrainEff: E.num("drivetrainEff"), regenEff: E.num("regenEff"),
  auxBaseW: E.num("auxBasePower"), hvacWPerDeg: E.num("hvacPerDegree") };
const i3: E.VehicleParams = { ...base, massKg: 1270, cd: 0.29, frontalAreaM2: 2.38, usableKWh: 18.8 };

// trips with charging during the drive or SoC rising are excluded (energy <= 0 or SoC end >= start)
const valid = rows.filter((r) => r.energy_kwh > 0 && r.soc_end < r.soc_start);
const trips: E.TripRecord[] = valid.map((r) => ({
  id: r.trip, date: r.date, socStartPct: r.soc_start * 100, socEndPct: r.soc_end * 100, actualKWh: r.energy_kwh,
  source: "bluetooth-obd",
  trip: { tempC: r.temp_c, elevGainM: r.gain_m, elevLossM: r.loss_m,
    parts: (["city", "suburban", "highway"] as const).filter((t) => r[`${t}_km`] > 0)
      .map((t) => ({ type: t, km: r[`${t}_km`], speedKmh: r[`${t}_speedKmh`], stopsPerKm: r[`${t}_stopsPerKm`] })) },
}));

const replay = E.replayHistory(i3, trips);
const byId = new Map(valid.map((r) => [r.trip, r]));
const out = replay.rows.map((x, i) => {
  const r = byId.get(x.id)!;
  // constant consumption at the trip temperature, as in the baseline planner
  const b0 = (E.baselineWhPerKm(i3, r.temp_c) * r.dist_km) / 1000;
  // interval from previous trips only
  const prevRatios = replay.rows.slice(0, i).map((p) => p.actualKWh / p.modelKWh);
  const [lo, hi] = E.predictionInterval(x.kBefore, prevRatios);
  const hvacModelKw = (E.num("hvacPerDegree") * Math.abs(r.temp_c - E.num("comfortTemp"))) / 1000;
  return { id: x.id, season: r.season, km: r.dist_km, temp: r.temp_c, actual: x.actualKWh, b0, model: x.modelKWh, personal: x.predictedKWh,
    kBefore: x.kBefore, covered: x.actualKWh >= x.predictedKWh * lo && x.actualKWh <= x.predictedKWh * hi, historyN: prevRatios.length,
    hvacMeasuredKw: r.heating_kw + Math.max(r.aircon_kw, 0), hvacModelKw };
});

const ape = (p: number, a: number) => (Math.abs(p - a) / a) * 100;
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const summary = (sel: typeof out) => ({
  trips: sel.length,
  mapeB0: mean(sel.map((x) => ape(x.b0, x.actual))),
  mapeModel: mean(sel.map((x) => ape(x.model, x.actual))),
  mapePersonal: mean(sel.map((x) => ape(x.personal, x.actual))),
  medianRatioModel: median(sel.map((x) => x.actual / x.model)),
});
// hybrid model (physics x ML correction learned on VED, research/ved/hybrid_export.py) with k on top
const hybrid = (() => {
  let k = 1; const [cLo, cHi] = E.list("ratioClip"), alpha = E.num("ewmaAlpha");
  return trips.map((t, i) => {
    const h = out[i].model * E.correctionRatio(E.CORRECTION_MODEL, i3, t.trip);
    const pred = h * k;
    k = (1 - alpha) * k + alpha * Math.min(cHi, Math.max(cLo, t.actualKWh! / h));
    return { id: t.id, season: out[i].season, km: out[i].km, actual: out[i].actual, model: out[i].model, personal: out[i].personal, hybrid: h, hybridPersonal: pred };
  });
})();
const hsum = (sel: typeof hybrid) => ({ trips: sel.length, mapeModel: mean(sel.map((x) => ape(x.model, x.actual))), mapePersonal: mean(sel.map((x) => ape(x.personal, x.actual))),
  mapeHybrid: mean(sel.map((x) => ape(x.hybrid, x.actual))), mapeHybridPersonal: mean(sel.map((x) => ape(x.hybridPersonal, x.actual))) });
writeFileSync(`${here}results/i3_hybrid.json`, JSON.stringify({ all: hsum(hybrid), summer: hsum(hybrid.filter((x) => x.season === "summer")),
  winter: hsum(hybrid.filter((x) => x.season === "winter")), over20km: hsum(hybrid.filter((x) => x.km >= 20)) }, null, 1));
writeFileSync(`${here}results/i3_hybrid_trips.csv`, [Object.keys(hybrid[0]).join(","), ...hybrid.map((x) => Object.values(x).join(","))].join("\n"));
const after5 = out.filter((x) => x.historyN >= E.num("intervalMinTrips"));
const res = {
  vehicle: i3, excluded: rows.length - valid.length, finalK: replay.personalFactor,
  all: summary(out), summer: summary(out.filter((x) => x.season === "summer")), winter: summary(out.filter((x) => x.season === "winter")),
  over20km: summary(out.filter((x) => x.km >= 20)),
  intervalCoveragePct: (after5.filter((x) => x.covered).length / after5.length) * 100, intervalTrips: after5.length,
  hvac: { measuredMeanKw: mean(out.map((x) => x.hvacMeasuredKw)), modelMeanKw: mean(out.map((x) => x.hvacModelKw)),
    winterMeasuredKw: mean(out.filter((x) => x.season === "winter").map((x) => x.hvacMeasuredKw)),
    winterModelKw: mean(out.filter((x) => x.season === "winter").map((x) => x.hvacModelKw)),
    summerMeasuredKw: mean(out.filter((x) => x.season === "summer").map((x) => x.hvacMeasuredKw)),
    summerModelKw: mean(out.filter((x) => x.season === "summer").map((x) => x.hvacModelKw)) },
};
mkdirSync(`${here}results`, { recursive: true });
writeFileSync(`${here}results/i3_summary.json`, JSON.stringify(res, null, 1));
writeFileSync(`${here}results/i3_trips.csv`, [Object.keys(out[0]).join(","), ...out.map((x) => Object.values(x).join(","))].join("\n"));
console.log(JSON.stringify(res, null, 1));
