// Worked examples of trip and route recommendations (section 3.8), computed by the app core.
// Run: node --experimental-strip-types --no-warnings research/report/recommend_examples.ts
import { readFileSync, writeFileSync } from "node:fs";
import * as E from "../../lib/energy/src/index.ts";

const root = new URL("../../", import.meta.url).pathname;
const stations: E.StationRecord[] = JSON.parse(readFileSync(`${root}artifacts/api-server/src/data/ua_stations.json`, "utf8"));
const r1 = (x: number) => Math.round(x * 10) / 10;

// 3.8.1: Nissan Leaf 40 kWh, SoH 88 %, 10 km city + 88 km highway at 110 km/h, −5 °C, +350 / −260 m, start 90 %, no history
const leaf = E.findVehicle("nissan-leaf-40")!;
const trip: E.TripInput = { parts: [{ ...E.DEFAULT_PARTS.city, km: 10 }, { ...E.DEFAULT_PARTS.highway, km: 88, speedKmh: 110 }],
  tempC: -5, elevGainM: 350, elevLossM: 260 };
const t = E.recommendTrip({ vehicle: E.withStateOfHealth(leaf.params, 88), trip, personalFactor: 1, socStartPct: 90, lang: "uk" });
const tripExample = {
  forecastKWh: r1(t.base.energyKWh), arriveSocPct: Math.round(t.base.socArrivePct), arriveWorstPct: Math.round(t.base.socArriveWorstPct),
  items: t.items.map((i) => ({ label: i.label, savedKWh: r1(-i.deltaKWh), savedSocPp: r1(i.savedSocPct), extraMin: r1(i.deltaMinutes),
    minPerPp: i.minutesPerSocPct === null ? null : Math.round(i.minutesPerSocPct * 100) / 100 })),
  fix: t.fix && { label: t.fix.label, extraMin: r1(t.fix.deltaMinutes), arriveWorstPct: Math.round(t.fix.socArriveWorstPct) },
};

// 3.8.2: Nissan Leaf, SoH 85 %, Dnipro -> Cherkasy, −8 °C, start 35 %, distances by (3.25), simulated status
const now = new Date("2026-12-02T14:00:00Z");
const city = (id: string) => E.UA_CITIES.find((c) => c.id === id)!;
const req = { from: city("dnipro"), to: city("cherkasy"), vehicle: E.withStateOfHealth(leaf.params, 85), connectors: leaf.connectors,
  maxDcKw: leaf.maxDcKw, socStartPct: 35, reservePct: 10, tempC: -8, personalFactor: 1, stations, now,
  status: (s: E.StationRecord) => E.simulatedStatus(s, now).evses };
const cur = E.planRoute(req);
const rr = E.recommendRoute(req, cur, "uk");
const routeExample = {
  base: { stops: rr.base.stops, minutes: Math.round(rr.base.totalMinutes), safe: rr.base.found && !rr.base.risky },
  items: rr.items.map((i) => ({ id: i.id, value: i.value, stops: i.stops, minutes: Math.round(i.totalMinutes), savedMin: Math.round(-i.deltaMinutes) })),
};
const result = { trip: tripExample, route: routeExample };
writeFileSync(`${root}research/results/recommend_examples.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
