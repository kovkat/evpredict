// Numbers for the thesis computed by the app core:
//   1) Shapley decomposition example with additivity check;
//   2) simulated live status of DC station places and the probability that a station still works on arrival;
//   3) plans for all ordered city pairs and three vehicles: found, risky, none;
//   4) forecast and planning speed.
// Run: node --experimental-strip-types --no-warnings research/report/numbers.ts
// Output: research/results/report_numbers.json and report_numbers.md
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { cpus } from "node:os";
import * as E from "../../lib/energy/src/index.ts";

const root = new URL("../../", import.meta.url).pathname;
const stations: E.StationRecord[] = JSON.parse(readFileSync(`${root}artifacts/api-server/src/data/ua_stations.json`, "utf8"));
const SNAPSHOT = new Date("2026-10-10T00:00:00Z");
const r2 = (x: number) => Math.round(x * 100) / 100;
const fmt = (x: number, d = 2) => x.toFixed(d).replace(".", ",").replace("-", "−");
const quant = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b), pos = (s.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
};

// 1) Shapley example
const leaf = E.findVehicle("nissan-leaf-40")!;
const exampleInput = { vehicle: "nissan-leaf-40", sohPct: 88, k: 1.12, cityKm: 10, highwayKm: 80, highwaySpeedKmh: 110, tempC: -5, elevGainM: 150, elevLossM: 120 };
const trip: E.TripInput = {
  parts: [{ ...E.DEFAULT_PARTS.city, km: exampleInput.cityKm }, { ...E.DEFAULT_PARTS.highway, km: exampleInput.highwayKm, speedKmh: exampleInput.highwaySpeedKmh }],
  tempC: exampleInput.tempC, elevGainM: exampleInput.elevGainM, elevLossM: exampleInput.elevLossM,
};
const f = E.forecastTrip({ vehicle: E.withStateOfHealth(leaf.params, exampleInput.sohPct), trip, personalFactor: exampleInput.k, socStartPct: 90, lang: "uk" });
const sumParts = f.baseKWh + f.contributions.reduce((s, c) => s + c.kWh, 0);
const shapley = {
  input: exampleInput, forecastKWh: r2(f.energyKWh), referenceKWh: r2(f.baseKWh),
  contributions: Object.fromEntries(f.contributions.map((c) => [c.label, r2(c.kWh)])),
  additivityErrorKWh: Math.abs(sumParts - f.energyKWh), explanation: f.explanation,
};

// 2) live status: share of DC places down at 200 moments, places per station, work probability ahead
const dc = stations.filter((s) => s.dc && E.isBuilt(s));
const moments = Array.from({ length: 200 }, (_, i) => new Date(SNAPSHOT.getTime() + i * 7.3 * 3.6e6));
let placesDown = 0, placesAll = 0, stationsDown = 0;
for (const t of moments) for (const s of dc) {
  const ev = E.simulatedStatus(s, t).evses;
  placesAll += ev.length; placesDown += ev.filter((e) => e === "OUTOFORDER").length;
  if (ev.every((e) => e === "OUTOFORDER")) stationsDown++;
}
const status = {
  dcStations: dc.length, stations: stations.length,
  places: Object.entries(dc.reduce<Record<string, number>>((m, s) => { const k = String(E.stationPlaces(s)); m[k] = (m[k] ?? 0) + 1; return m; }, {})),
  placesDownPct: r2((100 * placesDown) / placesAll), stationsDownPct: r2((100 * stationsDown) / (moments.length * dc.length)),
  availability: E.num("placeAvailability"), meanDowntimeH: E.num("meanDowntimeH"),
  workProbAhead: Object.fromEntries([1, 3, 6, 12].map((h) => [h, {
    available: r2(E.placeWorkProb("AVAILABLE", h)), outOfOrder: r2(E.placeWorkProb("OUTOFORDER", h)), unknown: r2(E.placeWorkProb("UNKNOWN", h)) }])),
};

// 3-4) routes and speed
const cars = ["nissan-leaf-40", "kia-niro-ev-64", "tesla-model-3-sr"].map((id) => E.findVehicle(id)!);
const routeStats: Record<string, unknown>[] = [];
for (const v of cars) {
  const times: number[] = []; let found = 0, risky = 0, none = 0, stops = 0;
  for (const a of E.UA_CITIES) for (const b of E.UA_CITIES) {
    if (a.id === b.id) continue;
    const t0 = performance.now();
    const r = E.planRoute({ from: a, to: b, vehicle: E.withStateOfHealth(v.params, 90), ratedVehicle: v.params, connectors: v.connectors,
      maxDcKw: v.maxDcKw, socStartPct: 90, reservePct: 10, tempC: 0, personalFactor: 1, stations, now: SNAPSHOT,
      status: (s) => E.simulatedStatus(s, SNAPSHOT).evses });
    times.push(performance.now() - t0);
    if (!r.evpredict.found) none++; else if (r.evpredict.risky) risky++; else { found++; stops += r.evpredict.stops.length - 2; }
  }
  routeStats.push({ vehicle: v.id, pairs: times.length, found, risky, noPlan: none, meanStops: r2(stops / Math.max(found, 1)),
    medianMs: r2(quant(times, 0.5)), p95Ms: r2(quant(times, 0.95)), maxMs: r2(Math.max(...times)) });
}
const ft: number[] = [];
for (let i = 0; i < 2000; i++) {
  const t0 = performance.now();
  E.forecastTrip({ vehicle: leaf.params, trip, personalFactor: 1.1, socStartPct: 90 });
  ft.push(performance.now() - t0);
}
const perf = { forecastMedianMs: Number(quant(ft, 0.5).toFixed(3)), cpu: cpus()[0]?.model ?? "", cores: cpus().length, node: process.version };

const result = { generated: new Date().toISOString(), shapley, status, routes: routeStats, perf };
const out = `${root}research/results/`;
mkdirSync(out, { recursive: true });
writeFileSync(`${out}report_numbers.json`, JSON.stringify(result, null, 2));

const c = shapley.contributions as Record<string, number>;
const md = [
  "# Числа для пояснювальної записки", "",
  "Розраховано скриптом `research/report/numbers.ts` за поточними значеннями реєстру параметрів.", "",
  "## Приклад розкладу прогнозу (п. 3.3)", "",
  `Nissan Leaf 40 кВт·год, SoH ${exampleInput.sohPct} %, k = ${fmt(exampleInput.k)}; ${exampleInput.cityKm} км містом і ${exampleInput.highwayKm} км трасою на ${exampleInput.highwaySpeedKmh} км/год, ${fmt(exampleInput.tempC, 0)} °C, набір висоти ${exampleInput.elevGainM} м.`, "",
  `Прогноз ${fmt(shapley.forecastKWh)} кВт·год = ${fmt(shapley.referenceKWh)} (еталон) ` + Object.entries(c).map(([k, x]) => `${x >= 0 ? "+" : "−"} ${fmt(Math.abs(x))} (${k})`).join(" ") + " кВт·год.", "",
  `Похибка адитивності: ${shapley.additivityErrorKWh.toExponential(1)} кВт·год.`, "",
  "## Статус зарядних місць (симуляція, п. 3.4)", "",
  `Станцій України: ${status.stations}, з них постійного струму: ${status.dcStations}. Кількість місць: ` + status.places.map(([k, n]) => `${k} – ${n}`).join(", ") + ".",
  `A = ${fmt(status.availability, 3)}, D = ${status.meanDowntimeH} год. У 200 моментах не працювало ${fmt(status.placesDownPct, 1)} % місць; станцій, де не працює жодне місце, ${fmt(status.stationsDownPct, 1)} %.`,
  "Імовірність, що місце працює через h год: " + Object.entries(status.workProbAhead).map(([h, p]) => `${h} год – ${fmt(p.available)} (зараз працює), ${fmt(p.outOfOrder)} (зараз не працює)`).join("; ") + ".", "",
  "## Плани для всіх пар міст (0 °C, старт 90 %, резерв 10 %)", "",
  "| Автомобіль | Пар | Знайдено | Ризикований | Немає плану | Зупинок у середньому | Медіана, мс | 95-й процентиль, мс | Максимум, мс |",
  "|---|---|---|---|---|---|---|---|---|",
  ...routeStats.map((r) => `| ${r.vehicle} | ${r.pairs} | ${r.found} | ${r.risky} | ${r.noPlan} | ${fmt(r.meanStops as number, 1)} | ${fmt(r.medianMs as number, 1)} | ${fmt(r.p95Ms as number, 0)} | ${fmt(r.maxMs as number, 0)} |`), "",
  `Прогноз з поясненням: медіана ${fmt(perf.forecastMedianMs, 3)} мс (${perf.cpu}, ${perf.cores} ${perf.cores >= 2 && perf.cores <= 4 ? "ядра" : "ядер"}, Node.js ${perf.node}).`, "",
];
writeFileSync(`${out}report_numbers.md`, md.join("\n"));
console.log(md.join("\n"));
