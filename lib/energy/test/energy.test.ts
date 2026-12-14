import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  VEHICLE_CATALOG, findVehicle, segmentEnergyWh, updatePersonalFactor, DEFAULT_PARTS, tripEnergyWh, validateTrip,
  explainShapley, FACTORS, forecastTrip, generateTrips, DRIVER_PROFILES, replayHistory, SimulatedTripSource, summarize,
  buildGraph, plan, reliefEnergyWh, type TripInput, safetyFromHistory, DEFAULT_SAFETY, predictionInterval, dcPowerKw, chargeTimeH, num, list,
} from "../src/index.ts";

const fiat = findVehicle("fiat-500e-2013")!.params;
const winterHighway: TripInput = {
  parts: [{ ...DEFAULT_PARTS.city, km: 8 }, { ...DEFAULT_PARTS.highway, km: 70 }],
  tempC: -5, elevGainM: 350, elevLossM: 260,
};

test("vehicle catalogue parameters are valid", () => {
  assert.ok(VEHICLE_CATALOG.length >= 8);
  for (const v of VEHICLE_CATALOG) {
    assert.ok(v.params.usableKWh > 10 && v.params.massKg > 1000 && v.params.cd > 0.2 && v.params.cd < 0.4, v.id);
  }
});

test("physics: consumption grows with speed and cold, descent regenerates", () => {
  const e = (v: number, t: number, g = 0) => segmentEnergyWh(fiat, { lengthM: 10000, speedMs: v / 3.6, gradePct: g, tempC: t }).energyWh;
  assert.ok(e(130, 20) > e(90, 20) && e(90, 20) > e(70, 20));
  assert.ok(e(50, -10) > e(50, 20));
  assert.ok(e(90, 20, -4) < 0);
});

test("Shapley values are additive", () => {
  for (const k of [0.9, 1, 1.15]) {
    const ex = explainShapley(fiat, winterHighway, k);
    const sum = FACTORS.reduce((s, f) => s + ex.phi[f], 0);
    assert.ok(Math.abs(ex.baseWh + sum - ex.predWh) < 1e-6);
    assert.ok(Math.abs(ex.predWh - tripEnergyWh(fiat, winterHighway) * k) < 1e-6);
  }
});

test("explanation is monotone in speed", () => {
  const faster = { ...winterHighway, parts: winterHighway.parts.map((p) => p.type === "highway" ? { ...p, speedKmh: 130 } : p) };
  assert.ok(explainShapley(fiat, faster, 1).phi.speed > explainShapley(fiat, winterHighway, 1).phi.speed);
  const colder = { ...winterHighway, tempC: -15 };
  assert.ok(explainShapley(fiat, colder, 1).phi.weather > explainShapley(fiat, winterHighway, 1).phi.weather);
});

test("forecast: status, interval, what-if scenarios", () => {
  const f = forecastTrip({ vehicle: fiat, trip: winterHighway, socStartPct: 90, lang: "uk" });
  assert.ok(f.energyKWh > 0 && f.energyLowKWh < f.energyKWh && f.energyHighKWh > f.energyKWh);
  assert.equal(Math.round(f.socArrivePct * 1000), Math.round((90 - f.socUsedPct) * 1000));
  assert.ok(["ok", "tight", "insufficient"].includes(f.status));
  const slower = f.whatIf.find((w) => w.id === "highway-slower")!;
  assert.ok(slower.deltaKWh < 0 && slower.deltaMinutes > 0);
  assert.ok(f.explanation.length >= 1 && f.explanation.length <= 3);
  const empty = forecastTrip({ vehicle: fiat, trip: winterHighway, socStartPct: 20 });
  assert.equal(empty.status, "insufficient");
});

test("trip validation rejects bad input", () => {
  assert.ok(validateTrip({ parts: [], tempC: 20, elevGainM: 0, elevLossM: 0 }).length > 0);
  assert.ok(validateTrip({ ...winterHighway, tempC: 80 }).length > 0);
  assert.equal(validateTrip(winterHighway).length, 0);
});

test("personal factor is clipped and smoothed", () => {
  assert.ok(Math.abs(updatePersonalFactor(1, 10, 5, 0.2) - 1.2) < 1e-12);
  assert.ok(Math.abs(updatePersonalFactor(1, 100, 5, 0.2) - 1.2) < 1e-12); // clipped to 2.0
  assert.ok(Math.abs(updatePersonalFactor(1, 1, 5, 0.2) - 0.9) < 1e-12); // clipped to 0.5
});

test("simulator is reproducible, personalization helps an atypical driver", () => {
  const dyn = DRIVER_PROFILES.find((d) => d.id === "dynamic")!;
  const a = generateTrips(fiat, dyn, { count: 40, seed: 7 });
  const b = generateTrips(fiat, dyn, { count: 40, seed: 7 });
  assert.deepEqual(a, b);
  const r = replayHistory(fiat, a);
  assert.equal(r.trips, 40);
  assert.ok(r.personalFactor > 1.05);
  assert.ok(r.mapePersonalLast10Pct! < r.mapeModelPct);
});

test("per-second simulator: SoC decreases, energy matches SoC", () => {
  const src = new SimulatedTripSource(fiat, [{ lengthKm: 5, targetKmh: 50, gradePct: 0, stopsPerKm: 1.5 }],
    { tempC: 10, socStartPct: 80, seed: 1, style: 1, speedNoiseKmh: 0 });
  const s = summarize(src, fiat.usableKWh);
  assert.ok(s.socDrop > 0 && s.km > 4.9);
  assert.ok(Math.abs(s.energyKWh - (s.socDrop / 100) * fiat.usableKWh) < 0.05);
});

test("RCSPP finds a feasible route with charging", () => {
  const g = buildGraph(
    [{ id: "A", x: 0, y: 0, elevM: 100 }, { id: "C", x: 100, y: 0, elevM: 100, chargerKW: 50 }, { id: "B", x: 200, y: 0, elevM: 100 }],
    [{ from: "A", to: "C", lengthKm: 100, speedKmh: 90 }, { from: "C", to: "B", lengthKm: 100, speedKmh: 90 }]);
  const r = plan(g, "A", "B", fiat, { tempC: 20, socStart: 0.9, socMin: 0.1, socArriveMin: 0.1,
    chargeTargets: [0.6, 0.8, 1.0], personalFactor: 1, useHeuristic: true, vMaxKmh: 90 });
  assert.ok(r.label && r.label.soc >= 0.1);
});

test("synthetic trips fit a small battery", () => {
  for (const d of DRIVER_PROFILES) for (const r of generateTrips(fiat, d, { count: 60, seed: 11 })) {
    assert.ok(r.socEndPct >= 0 && r.socStartPct <= 100 && r.socEndPct < r.socStartPct, r.id);
  }
});

test("short trips with coarse SoC do not affect k", () => {
  const recs = generateTrips(fiat, DRIVER_PROFILES[2], { count: 30, seed: 5 });
  const r = replayHistory(fiat, recs);
  for (const row of r.rows) if (!row.reliable) assert.equal(row.kAfter, row.kBefore);
  assert.ok(r.reliableTrips < r.trips || r.rows.every((x) => x.reliable));
});

import { stationWorkProb, placeWorkProb, placeUp, simulatedStatus, stationState, buildCorridorGraph, planBaseline, labelToPlan, executePlan, fitRoadFactors, haversineKm as hav } from "../src/index.ts";

const station = (o: Partial<import("../src/index.ts").StationRecord>) => ({ id: 1, title: "", town: "", lat: 50, lon: 30, maxKw: 50, dc: true,
  connectors: ["CCS"], points: 1, statusTypeId: 50, lastVerified: "2026-06-01T00:00:00Z", ...o });

test("road corridor: stations near the road are included, distances follow the road", () => {
  // straight line A-B ~143 km; the road bends north via (50.7, 31)
  const a = { id: "A", lat: 50, lon: 30 }, b = { id: "B", lat: 50, lon: 32 }, bend = { lat: 50.7, lon: 31 };
  const st = [station({ id: 1, lat: 50.69, lon: 31.0 }), station({ id: 2, lat: 50.0, lon: 31.0 })];
  const o = { corridorKm: 30, circuity: 1.25, maxEdgeKm: 800, highwayKmh: 90, connectors: ["CCS"] as const, vehicleMaxDcKw: 100 };
  const straight = buildCorridorGraph(a, b, st, { ...o, connectors: ["CCS"] });
  assert.deepEqual(straight.nodes.map((n) => n.id).sort(), ["A", "B", "s2"]);
  const roadKm = 2 * hav(a.lat, a.lon, bend.lat, bend.lon) * 1.05;
  const road = { points: [a, bend, b], km: roadKm };
  const { graph, nodes } = buildCorridorGraph(a, b, st, { ...o, connectors: ["CCS"], road });
  // station 2 is on the straight line, ~78 km from the road
  assert.deepEqual(nodes.map((n) => n.id).sort(), ["A", "B", "s1"]);
  const ab = graph.adj.get("A")!.find((e) => e.to === "B")!.lengthKm;
  assert.ok(Math.abs(ab - roadKm) < 1e-6, `A-B along the road ${ab} != ${roadKm}`);
  const as1 = graph.adj.get("A")!.find((e) => e.to === "s1")!.lengthKm;
  assert.ok(as1 > hav(a.lat, a.lon, 50.69, 31) && as1 < roadKm / 2 + 3);
  // exact edge distance overrides the estimate
  const fixed = buildCorridorGraph(a, b, st, { ...o, connectors: ["CCS"], road: { ...road, legKm: { "A>s1": 120 } } });
  assert.equal(fixed.graph.adj.get("A")!.find((e) => e.to === "s1")!.lengthKm, 120);
});

test("live status: working places stay likely up, failed ones recover towards the long-run share", () => {
  const A = num("placeAvailability");
  assert.equal(placeWorkProb("AVAILABLE", 0), 1);
  assert.equal(placeWorkProb("OUTOFORDER", 0), 0);
  assert.equal(placeWorkProb("UNKNOWN", 5), A);
  assert.ok(placeWorkProb("AVAILABLE", 5) > 0.95 && placeWorkProb("AVAILABLE", 5) < 1);
  assert.ok(Math.abs(placeWorkProb("AVAILABLE", 1e5) - A) < 1e-9 && Math.abs(placeWorkProb("OUTOFORDER", 1e5) - A) < 1e-9);
  // two places: the station works if any place works
  assert.ok(Math.abs(stationWorkProb(["UNKNOWN", "UNKNOWN"], 0) - (1 - (1 - A) ** 2)) < 1e-12);
  // an outage switches off the whole station once, not each place on its own
  assert.ok(Math.abs(stationWorkProb(["UNKNOWN", "UNKNOWN"], 0, 0.5) - 0.5 * (1 - (1 - A) ** 2)) < 1e-12);
  assert.equal(stationWorkProb(["OUTOFORDER", "CHARGING"], 0), 1);
  // simulated places are up about A of the time, the status is repeatable
  let up = 0; for (let i = 0; i < 4000; i++) if (placeUp(i * 7919 + 1, 500)) up++;
  assert.ok(Math.abs(up / 4000 - A) < 0.03, String(up / 4000));
  const s = station({ id: 42, points: 2, connectors: ["CCS", "CHAdeMO"] }), at = new Date("2026-11-01T12:00:00Z");
  assert.deepEqual(simulatedStatus(s, at).evses, simulatedStatus(s, at).evses);
  assert.ok(simulatedStatus(s, at, { load: 0, outage: 1 }).evses.every((e) => e === "OUTOFORDER"));   // without power: does not work
});

test("corridor graph: compatible DC stations near the axis, forward edges only", () => {
  const a = { id: "A", lat: 50.45, lon: 30.52 }, b = { id: "B", lat: 49.84, lon: 24.03 };
  const st = [station({ id: 1, lat: 50.25, lon: 28.66 }), station({ id: 2, lat: 50.25, lon: 28.66, connectors: ["CHAdeMO"] }),
    station({ id: 3, lat: 46.48, lon: 30.72 }), station({ id: 4, lat: 50.25, lon: 28.66, dc: false })];
  const { graph, nodes } = buildCorridorGraph(a, b, st, { corridorKm: 30, circuity: 1.25, maxEdgeKm: 800, highwayKmh: 90,
    connectors: ["CCS"], vehicleMaxDcKw: 100 });
  assert.deepEqual(nodes.map((n) => n.id).sort(), ["A", "B", "s1"]);
  assert.ok(graph.adj.get("B")!.length === 0 && graph.adj.get("s1")!.every((e) => e.to === "B"));
  assert.ok(Math.abs(graph.adj.get("A")!.find((e) => e.to === "B")!.lengthKm - hav(a.lat, a.lon, b.lat, b.lon) * 1.25) < 1e-9);
});

test("baseline and RCSPP find plans, execution with replanning avoids a failed station", () => {
  const nodes = [
    { id: "A", x: 0, y: 0, elevM: 0, lat: 50, lon: 30 }, { id: "S1", x: 100, y: 0, elevM: 0, chargerKW: 50, lat: 50, lon: 31.4 },
    { id: "S2", x: 105, y: 0, elevM: 0, chargerKW: 50, lat: 50, lon: 31.47 }, { id: "B", x: 200, y: 0, elevM: 0, lat: 50, lon: 32.8 }];
  const edges = [["A", "S1", 160], ["A", "S2", 165], ["S1", "S2", 5], ["S1", "B", 160], ["S2", "B", 155]].map(([f, t, km]) => ({ from: f as string, to: t as string, lengthKm: km as number, speedKmh: 90 }));
  const g = buildGraph(nodes, edges, true);
  const p = findVehicle("nissan-leaf-40")!.params;
  const base = planBaseline(g, "A", "B", p, { whPerKm: 160, socStart: 0.9, socMin: 0.1, chargeTo: 0.8 })!;
  assert.ok(base && base.steps.some((s) => s.chargeTo));
  const o = { tempC: 20, socStart: 0.9, socMin: 0.1, socArriveMin: 0.1, chargeTargets: [0.6, 0.8], personalFactor: 1, useHeuristic: true, vMaxKmh: 90 };
  const r = plan(g, "A", "B", p, o); const pl = labelToPlan(r.label, r.expanded)!;
  const stop = pl.steps.find((s) => s.chargeTo)!.node;
  const world = { vehicle: p, driver: DRIVER_PROFILES[1], tempC: 20, headWindMs: 0, circuity: 1.25, edgeNoise: () => 1,
    stationWorks: (id: string) => id !== stop };
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const res = executePlan(pl, g, nodeMap, world, 0.9, 0.1, { replan: (from, soc, exclude) => {
    const rr = plan(g, from, "B", p, { ...o, socStart: soc, exclude }); return labelToPlan(rr.label, rr.expanded); } });
  assert.equal(res.failedStations, 1);
  assert.equal(res.replans, 1);
  assert.ok(res.completed);
});

test("per road type factors separate city and highway behaviour", () => {
  const dyn = DRIVER_PROFILES.find((d) => d.id === "dynamic")!;
  const kia = findVehicle("kia-niro-ev-64")!.params;
  const rf = fitRoadFactors(kia, generateTrips(kia, dyn, { count: 60, seed: 3 }), 1.15);
  assert.ok(rf.city > 1.05 && rf.highway > 1.05);
});

test("route planner: no plan without DC on a long trip, plan with DC", async () => {
  const { planRoute } = await import("../src/route-planner.ts");
  const { findVehicle } = await import("../src/vehicles.ts");
  const A = { id: "a", lat: 50, lon: 30 }, B = { id: "b", lat: 50, lon: 34.5 }; // ~320 km straight
  const st = [1, 2, 3].map((i) => ({ id: i, title: `S${i}`, town: "", lat: 50, lon: 30 + i * 1.1, maxKw: 50, dc: true, connectors: ["CCS"],
    points: 2, statusTypeId: 50, lastVerified: "2026-01-01T00:00:00Z", checkinsOk: 0, checkinsFailed: 0 }));
  const go = (id: string) => { const m = findVehicle(id)!; return planRoute({ from: A, to: B, vehicle: m.params,
    connectors: m.connectors, maxDcKw: m.maxDcKw, socStartPct: 90, reservePct: 10, tempC: 10, personalFactor: 1, stations: st, now: new Date("2026-10-01") }); };
  assert.equal(go("fiat-500e-2013").evpredict.found, false);
  const r = go("chevrolet-bolt");
  assert.ok(r.evpredict.found && r.evpredict.minSocPct >= 10 - 1e-6 && r.evpredict.stops.length >= 3);
});

test("safety factor and interval: from history, defaults without it", () => {
  assert.equal(safetyFromHistory(1.1, [1.1, 1.2]), DEFAULT_SAFETY);                 // < 10 trips
  const stable = Array.from({ length: 20 }, () => 1.0);
  assert.equal(safetyFromHistory(1.0, stable), 1.03);                                // lower bound
  const noisy = Array.from({ length: 20 }, (_, i) => 0.8 + i * 0.03);                // 0.80..1.37
  const s = safetyFromHistory(1.0, noisy);
  assert.ok(s > 1.2 && s <= 1.5, String(s));                                         // unstable driver, larger margin
  assert.deepEqual(predictionInterval(1, [1, 1]), list("defaultInterval"));
  const [lo, hi] = predictionInterval(1.0, noisy);
  assert.ok(lo <= 0.97 && hi >= 1.03 && lo < hi);
  // conformal bounds: 2nd and 19th of 20 values
  assert.ok(Math.abs(lo - 0.83) < 1e-9 && Math.abs(hi - 1.34) < 1e-9, `${lo} ${hi}`);
  assert.ok(Math.abs(s - 1.34) < 1e-9);
});

test("text explanation uses computed numbers only", () => {
  const f = forecastTrip({ vehicle: fiat, trip: winterHighway, socStartPct: 90, personalFactor: 1.15, lang: "uk" });
  const top = [...f.contributions].sort((a, b) => Math.abs(b.kWh) - Math.abs(a.kWh))[0];
  assert.ok(f.explanation[0].startsWith(top.label[0].toUpperCase()));
  assert.ok(f.explanation[0].includes(Math.abs(top.kWh).toFixed(1).replace(".", ",")));
  assert.ok(f.explanation.every((x) => !/-\d/.test(x)), f.explanation.join(" | "));
});

test("corridor widens when the narrow one has no feasible plan", async () => {
  const { planRoute } = await import("../src/route-planner.ts");
  const m = findVehicle("nissan-leaf-40")!;
  const A = { id: "a", lat: 50, lon: 30 }, B = { id: "b", lat: 50, lon: 34.5 };
  // stations ~45 km north of the axis: outside 30 km, inside 60 km
  const st = [1, 2, 3].map((i) => station({ id: i, lat: 50.4, lon: 30 + i * 1.1, connectors: ["CHAdeMO"], points: 2 }));
  const r = planRoute({ from: A, to: B, vehicle: m.params, connectors: m.connectors, maxDcKw: m.maxDcKw,
    socStartPct: 90, reservePct: 10, tempC: 10, personalFactor: 1, stations: st, now: new Date("2026-10-01") });
  assert.equal(r.corridorKm, 60);
  assert.ok(r.evpredict.found && !r.evpredict.risky && r.evpredict.stops.some((s) => s.kind === "station"));
});

test("own AC point: car without DC gets a plan, power limited by the onboard charger", async () => {
  const { planRoute } = await import("../src/route-planner.ts");
  const m = findVehicle("fiat-500e-2013")!;
  const A = { id: "a", lat: 50, lon: 30 }, B = { id: "b", lat: 50, lon: 31.6 }; // ~115 km straight, ~143 km by road
  const own = { ...station({ id: 1, lat: 50.02, lon: 30.8, connectors: [] }), maxKw: 11, dc: false, own: true, statusTypeId: null, lastVerified: null };
  const go = (st: typeof own[]) => planRoute({ from: A, to: B, vehicle: m.params, connectors: m.connectors,
    maxDcKw: m.maxDcKw, maxAcKw: m.maxAcKw, socStartPct: 100, reservePct: 10, tempC: 10, personalFactor: 1, stations: st, now: new Date("2026-10-01") });
  assert.equal(go([]).evpredict.found, false);
  const r = go([own]);
  const stop = r.evpredict.stops.find((s) => s.kind === "station")!;
  assert.ok(r.evpredict.found && !r.evpredict.risky && stop.own && stop.ac && stop.state === undefined);   // own point: no status, always usable
  assert.equal(stop.maxKw, m.maxAcKw);                                          // onboard charger 6.6 kW, not the 11 kW point
  const kwh = (m.params.usableKWh * (stop.chargeToPct! - stop.socArrivePct)) / 100;
  assert.ok(Math.abs(stop.chargeMinutes! - ((kwh / m.maxAcKw) * 60 + num("connectMinutes"))) < 2, String(stop.chargeMinutes));
  // own DC point is unusable without DC
  assert.equal(go([{ ...own, dc: true }]).evpredict.found, false);
});

test("station states: free, busy, down, no data; a station that does not work is not a stop", () => {
  assert.equal(stationState(["OUTOFORDER", "AVAILABLE"]), "free");
  assert.equal(stationState(["CHARGING", "OUTOFORDER"]), "busy");
  assert.equal(stationState(["OUTOFORDER", "OUTOFORDER"]), "down");
  assert.equal(stationState(["UNKNOWN", "OUTOFORDER"]), "unknown");
  assert.equal(stationState([]), "unknown");
  const p = findVehicle("nissan-leaf-40")!.params;
  const g = buildGraph([
    { id: "A", x: 0, y: 0, elevM: 0 }, { id: "S1", x: 100, y: 0, elevM: 0, chargerKW: 50 },
    { id: "S2", x: 100, y: 10, elevM: 0, chargerKW: 50 }, { id: "B", x: 200, y: 0, elevM: 0 }],
    [{ from: "A", to: "S1", lengthKm: 150, speedKmh: 90 }, { from: "A", to: "S2", lengthKm: 155, speedKmh: 90 },
     { from: "S1", to: "B", lengthKm: 150, speedKmh: 90 }, { from: "S2", to: "B", lengthKm: 155, speedKmh: 90 }], true);
  const o = { tempC: 20, socStart: 0.9, socMin: 0.1, socArriveMin: 0.1, chargeTargets: [0.5, 0.6, 0.7, 0.8, 0.9], personalFactor: 1, useHeuristic: true, vMaxKmh: 90 };
  const stopOf = (usable?: (id: string) => boolean) => labelToPlan(plan(g, "A", "B", p, { ...o, usable }).label, 0)?.steps.find((s) => s.chargeTo)?.node;
  assert.equal(stopOf(), "S1");                                              // shortest path
  assert.equal(stopOf((id) => id !== "S1"), "S2");                           // S1 does not work
  assert.equal(stopOf(() => false), undefined);                              // no station works: no plan
});

test("route: climb and headwind add energy, descent and tailwind reduce it", async () => {
  const { planRoute } = await import("../src/route-planner.ts");
  const m = findVehicle("kia-niro-ev-64")!;
  const st = [1, 2, 3].map((i) => station({ id: i, lat: 50, lon: 30 + i * 1.1, connectors: ["CCS"], points: 2 }));
  const go = (fromElev: number, toElev: number, headWindMs?: number) => planRoute({
    from: { id: "a", lat: 50, lon: 30, elevM: fromElev }, to: { id: "b", lat: 50, lon: 34.5, elevM: toElev },
    vehicle: m.params, connectors: m.connectors, maxDcKw: m.maxDcKw, socStartPct: 90, reservePct: 10,
    tempC: 10, headWindMs, personalFactor: 1, stations: st, now: new Date("2026-10-01") }).evpredict;
  const flat = go(0, 0), up = go(0, 600), down = go(600, 0), head = go(0, 0, 6), tail = go(0, 0, -6);
  assert.ok(flat.found && up.found && down.found && head.found && tail.found);
  assert.equal(flat.climbM, 0);
  assert.ok(up.energyKWh > flat.energyKWh && down.energyKWh < flat.energyKWh);
  assert.ok(Math.abs(up.climbM - 600) < 1e-9 && Math.abs(down.descentM - 600) < 1e-9);
  // 600 m climb, 1840 kg: m*g*h / efficiency ~3.6 kWh
  assert.ok(Math.abs(up.energyKWh - flat.energyKWh - (1840 * 9.81 * 600) / num("drivetrainEff") / 3.6e6) < 0.05);
  assert.ok(head.energyKWh > flat.energyKWh && tail.energyKWh < flat.energyKWh);
});

test("wind: bearing, headwind component, vector mean", async () => {
  const { bearingDeg, headWindComponent, meanWind } = await import("../src/stations.ts");
  assert.ok(Math.abs(bearingDeg({ lat: 50, lon: 30 }, { lat: 51, lon: 30 })) < 1e-9);            // north
  assert.ok(Math.abs(bearingDeg({ lat: 50, lon: 30 }, { lat: 50, lon: 31 }) - 90) < 0.5);       // east
  const west = { speedMs: 5, fromDeg: 270 };
  assert.ok(Math.abs(headWindComponent(west, 270) - 5) < 1e-9);                                 // heading west: headwind
  assert.ok(Math.abs(headWindComponent(west, 90) + 5) < 1e-9);                                  // heading east: tailwind
  assert.ok(Math.abs(headWindComponent(west, 0)) < 1e-9);                                       // crosswind
  const m = meanWind([west, { speedMs: 5, fromDeg: 90 }]);                                      // opposite winds cancel
  assert.ok(m.speedMs < 1e-9);
  const n = meanWind([{ speedMs: 4, fromDeg: 350 }, { speedMs: 4, fromDeg: 10 }]);               // averaging across north
  assert.ok(Math.abs(n.speedMs - 4 * Math.cos((10 * Math.PI) / 180)) < 1e-9 && (n.fromDeg < 1e-6 || n.fromDeg > 360 - 1e-6));
});

test("route: directional wind per edge bearing", async () => {
  const { planRoute } = await import("../src/route-planner.ts");
  const m = findVehicle("kia-niro-ev-64")!;
  const st = [1, 2, 3].map((i) => station({ id: i, lat: 50, lon: 30 + i * 1.1, connectors: ["CCS"], points: 2 }));
  const go = (wind?: { speedMs: number; fromDeg: number }) => planRoute({ from: { id: "a", lat: 50, lon: 30 }, to: { id: "b", lat: 50, lon: 34.5 },
    vehicle: m.params, connectors: m.connectors, maxDcKw: m.maxDcKw, socStartPct: 90, reservePct: 10,
    tempC: 10, wind, personalFactor: 1, stations: st, now: new Date("2026-10-01") }).evpredict;
  const calm = go(), fromEast = go({ speedMs: 6, fromDeg: 90 }), fromWest = go({ speedMs: 6, fromDeg: 270 }), side = go({ speedMs: 6, fromDeg: 0 });
  assert.ok(fromEast.energyKWh > calm.energyKWh && fromWest.energyKWh < calm.energyKWh);       // route heads east
  assert.ok(Math.abs(side.energyKWh - calm.energyKWh) / calm.energyKWh < 0.01);                  // crosswind has little effect
});

test("execution: relief and wind in the world; a relief-aware planner predicts arrival SoC", async () => {
  const { executePlan } = await import("../src/execution.ts");
  const m = findVehicle("kia-niro-ev-64")!;
  const p = m.params;
  const normal = DRIVER_PROFILES.find((d) => d.id === "normal")!;
  const A = { id: "A", lat: 50, lon: 30, elevM: 0 }, B = { id: "B", lat: 50, lon: 34.5, elevM: 800 };
  const st = [1, 2, 3].map((i) => station({ id: i, lat: 50, lon: 30 + i * 1.1, connectors: ["CCS"], points: 2, elevM: i * 200 }));
  const { graph, nodes } = buildCorridorGraph(A, B, st, { corridorKm: 30, circuity: 1.25, maxEdgeKm: 450, highwayKmh: 90,
    connectors: m.connectors, vehicleMaxDcKw: m.maxDcKw, now: new Date("2026-10-01") });
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const stops = (km: number) => (km > num("highwayEdgeMinKm") ? num("edgeStopsHighway") : num("edgeStopsCity"));
  const edge = (relief: boolean) => (e: { from: string; to: string; lengthKm: number; speedKmh: number }) => {
    const dh = nodeMap.get(e.to)!.elevM - nodeMap.get(e.from)!.elevM;
    return segmentEnergyWh(p, { lengthM: e.lengthKm * 1000, speedMs: e.speedKmh / 3.6, gradePct: 0, tempC: 10, stopsPerKm: stops(e.lengthKm) }).energyWh
      + (relief ? reliefEnergyWh(p, Math.max(dh, 0), Math.max(-dh, 0)) : 0);
  };
  const mk = (relief: boolean) => labelToPlan(plan(graph, "A", "B", p, { tempC: 10, socStart: 0.9, socMin: 0.1, socArriveMin: 0.1,
    chargeTargets: [0.6, 0.8, 0.9], personalFactor: 1, useHeuristic: false, vMaxKmh: 90, edgeEnergy: edge(relief) }).label, 0)!;
  const world = (extra: object) => ({ vehicle: p, driver: normal, tempC: 10, headWindMs: 0, edgeNoise: () => 1, stationWorks: () => true, circuity: 1.25, ...extra });
  const aware = mk(true), flat = mk(false);
  const ra = executePlan(aware, graph, nodeMap, world({ relief: true }), 0.9, 0.1);
  const rf = executePlan(flat, graph, nodeMap, world({ relief: true }), 0.9, 0.1);
  assert.ok(ra.completed && Math.abs(ra.arriveSoc - aware.plannedArriveSoc) < 1e-6);            // model matches the world
  assert.ok(rf.arriveSoc < flat.plannedArriveSoc - 0.02);                                        // without relief the arrival SoC is overestimated
  // tailwind on an eastbound route leaves more charge
  const tail = executePlan(aware, graph, nodeMap, world({ relief: true, wind: { speedMs: 6, fromDeg: 270 } }), 0.9, 0.1);
  assert.ok(tail.arriveSoc > ra.arriveSoc);
});

test("state of health scales usable capacity", async () => {
  const { withStateOfHealth } = await import("../src/vehicles.ts");
  const p = findVehicle("nissan-leaf-40")!.params;
  assert.ok(Math.abs(withStateOfHealth(p, 75).usableKWh - p.usableKWh * 0.75) < 1e-9);
  assert.ok(Math.abs(withStateOfHealth(p, 20).usableKWh - p.usableKWh * 0.4) < 1e-9);      // floor at 40 %
  assert.equal(withStateOfHealth(p, 120).usableKWh, p.usableKWh);
});

test("manual entry as a telemetry source", async () => {
  const { ManualEntrySource } = await import("../src/telemetry.ts");
  const s0 = { t: 0, distanceM: 0, speedKmh: 0, accelMs2: 0, elevM: 100, tempC: 5, socPct: 80, powerKw: 0 };
  const s1 = { ...s0, t: 1800, distanceM: 25000, socPct: 70, powerKw: 0 };
  const sum = summarize(new ManualEntrySource(s0, s1), 40);
  assert.equal(sum.samples, 2);
  assert.equal(sum.km, 25);
  assert.equal(sum.socDrop, 10);
  assert.equal(sum.minutes, 30);
});

test("execution: failed station leads to a detour without replanning, energy shortfall strands the car", async () => {
  const { executePlan } = await import("../src/execution.ts");
  const m = findVehicle("kia-niro-ev-64")!;
  const p = m.params, normal = DRIVER_PROFILES.find((d) => d.id === "normal")!;
  const A = { id: "A", lat: 50, lon: 30.5 }, B = { id: "B", lat: 50, lon: 36.5 };
  // two stations ~7 km apart mid-route
  const st = [station({ id: 1, lat: 50, lon: 33.5, connectors: ["CCS"], points: 2 }), station({ id: 2, lat: 50.05, lon: 33.55, connectors: ["CCS"], points: 2 })];
  const { graph, nodes } = buildCorridorGraph(A, B, st, { corridorKm: 30, circuity: 1.25, maxEdgeKm: 450, highwayKmh: 90,
    connectors: m.connectors, vehicleMaxDcKw: m.maxDcKw, now: new Date("2026-10-01") });
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const r = plan(graph, "A", "B", p, { tempC: 10, socStart: 0.9, socMin: 0.1, socArriveMin: 0.1, chargeTargets: [0.8, 0.9], personalFactor: 1, useHeuristic: false, vMaxKmh: 90 });
  const pl = labelToPlan(r.label, 0)!;
  const used = pl.steps.find((s) => s.chargeTo !== undefined)!.node;
  const world = { vehicle: p, driver: normal, tempC: 10, headWindMs: 0, circuity: 1.25, edgeNoise: () => 1, stationWorks: (id: string) => id !== used };
  const res = executePlan(pl, graph, nodeMap, world, 0.9, 0.1);
  assert.ok(res.completed && res.failedStations === 1 && res.detours === 1 && res.chargeStops === 1);
  // actual consumption 3x the model: stranded on the first edge
  const bad = executePlan(pl, graph, nodeMap, { ...world, stationWorks: () => true, edgeNoise: () => 3 }, 0.9, 0.1);
  assert.ok(!bad.completed && bad.minSoc < 0 && bad.belowReserve);
});

test("vehicle catalogue matches Open EV Data and vehicle specs", () => {
  const oed = JSON.parse(readFileSync(new URL("../../../research/params/data/oed_vehicles.json", import.meta.url), "utf8")).vehicles;
  for (const m of VEHICLE_CATALOG) {
    const o = oed[m.id];
    assert.equal(m.params.usableKWh, o.usable_kwh, m.id);
    if (m.maxDcKw > 0) {
      assert.equal(m.maxDcKw, o.dc_max_kw, m.id);
      assert.deepEqual(m.params.dcCurve, o.curve, m.id);
    }
  }
  // mass, Cd and frontal area from research/params/vehicle_specs.py
  const specs = JSON.parse(readFileSync(new URL("../../../research/params/results/vehicle_specs.json", import.meta.url), "utf8")).vehicles;
  for (const m of VEHICLE_CATALOG) {
    const v = specs[m.id];
    assert.deepEqual([m.params.massKg, m.params.cd, m.params.frontalAreaM2], [v.massKg, v.cd, v.frontalAreaM2], m.id);
  }
  const leaf = findVehicle("nissan-leaf-40")!.params;
  assert.equal(dcPowerKw(leaf, 50, 0.3), Math.min(50, 41 + (4 * 30) / 62));
  assert.equal(dcPowerKw(leaf, 22, 0.3), 22);
  const generic = { ...leaf, dcCurve: undefined };
  assert.equal(dcPowerKw(generic, 100, 0.2), 100);
  assert.ok(Math.abs(dcPowerKw(generic, 100, 0.85) - 42.5) < 1e-9);
  assert.ok(chargeTimeH(leaf, 50, 0.1, 0.8) > chargeTimeH(leaf, 50, 0.1, 0.6));
});

test("M/G/c queue: Erlang C, waits, places, outages raise load", async () => {
  const { erlangC, expectedWaitH, stationPlaces, placeLoad, sampleWaitH, createRng } = await import("../src/index.ts");
  assert.ok(Math.abs(erlangC(1, 0.5) - 0.5) < 1e-12);                // M/M/1: wait probability = rho
  assert.ok(Math.abs(erlangC(2, 1) - 1 / 3) < 1e-12);                // table value
  const S = num("queueServiceMin") / 60, cs2 = num("queueServiceCv2");
  assert.ok(Math.abs(expectedWaitH(1, 0.5) - 0.5 * S / 0.5 * (1 + cs2) / 2) < 1e-12);
  assert.ok(expectedWaitH(4, 0.5) < expectedWaitH(1, 0.5) / 5, "more places, much shorter queue");
  assert.equal(stationPlaces({ points: 4926, connectors: ["CHAdeMO", "NACS", "Other", "Type 2"] }), 4);
  assert.equal(stationPlaces({ points: 0, connectors: ["CCS"] }), 1);
  const u = list("queueLoadLevels")[2];
  const noon = placeLoad({ load: u, outage: 0, departureHour: 12 }, 12), night = placeLoad({ load: u, outage: 0, departureHour: 3 }, 3);
  assert.ok(noon > 1.5 * u && night < 0.2 * u);
  assert.ok(Math.abs(placeLoad({ load: u, outage: 0.5, departureHour: 12 }, 12) - 2 * noon) < 1e-12);
  assert.equal(placeLoad({ load: 0.9, outage: 0.5, departureHour: 12 }, 12), num("queueRhoMax"));
  // sampled mean matches W_q
  const rng = createRng(7); let sum = 0; for (let i = 0; i < 20000; i++) sum += sampleWaitH(1, 0.4, rng.next(), rng.next());
  assert.ok(Math.abs(sum / 20000 - expectedWaitH(1, 0.4)) / expectedWaitH(1, 0.4) < 0.05);
});

test("queue-aware plan: multi-place station at noon, nearest one at night", () => {
  const p = findVehicle("nissan-leaf-40")!.params;
  const g = buildGraph([
    { id: "A", x: 0, y: 0, elevM: 0 }, { id: "S1", x: 100, y: 0, elevM: 0, chargerKW: 50, places: 1 },
    { id: "S4", x: 100, y: 10, elevM: 0, chargerKW: 50, places: 4 }, { id: "B", x: 200, y: 0, elevM: 0 }],
    [{ from: "A", to: "S1", lengthKm: 150, speedKmh: 90 }, { from: "A", to: "S4", lengthKm: 155, speedKmh: 90 },
     { from: "S1", to: "B", lengthKm: 150, speedKmh: 90 }, { from: "S4", to: "B", lengthKm: 155, speedKmh: 90 }], true);
  const o = { tempC: 0, socStart: 0.9, socMin: 0.1, socArriveMin: 0.1, chargeTargets: [0.5, 0.6, 0.7, 0.8, 0.9], personalFactor: 1, useHeuristic: true, vMaxKmh: 90 };
  const u = list("queueLoadLevels")[2];
  const run = (extra: object) => labelToPlan(plan(g, "A", "B", p, { ...o, ...extra }).label, 0)!.steps.find((s) => s.chargeTo)!;
  assert.equal(run({}).node, "S1");
  const noon = run({ queue: { load: u, outage: 0, departureHour: 10.5 } });   // arrival ~12:10
  assert.equal(noon.node, "S4");
  assert.equal(run({ queue: { load: u, outage: 0, departureHour: 1 } }).node, "S1");
  // outages move demand to the remaining station
  const s1 = (q: { load: number; outage: number; departureHour: number }) => labelToPlan(plan(buildGraph([...g.nodes.values()].filter((n) => n.id !== "S4"),
    [...g.adj.values()].flat().filter((e) => e.from !== "S4" && e.to !== "S4"), true), "A", "B", p, { ...o, queue: q }).label, 0)?.steps.find((s) => s.chargeTo);
  assert.ok(s1({ load: u, outage: 0.25, departureHour: 10.5 })!.waitH! > 1.5 * s1({ load: u, outage: 0, departureHour: 10.5 })!.waitH!);
  // at 50 % the two-hour wait would drain the car below the reserve, so the station is not used
  assert.equal(s1({ load: u, outage: 0.5, departureHour: 10.5 }), undefined);
});

test("route planner: the fewer-stops mode never adds stops and is never faster", async () => {
  const { planRoute } = await import("../src/route-planner.ts");
  const { findVehicle } = await import("../src/vehicles.ts");
  const { UA_CITIES } = await import("../src/places.ts");
  const stations = JSON.parse(readFileSync(new URL("../../../artifacts/api-server/src/data/ua_stations.json", import.meta.url), "utf8"));
  const m = findVehicle("kia-niro-ev-64")!;
  const city = (id: string) => UA_CITIES.find((c) => c.id === id)!;
  const stops = (o: { stops: { kind: string }[] }) => o.stops.filter((s) => s.kind === "station").length;
  for (const [a, b] of [["kyiv", "lviv"], ["kyiv", "odesa"], ["kharkiv", "dnipro"]]) {
    const go = (fewerStops: boolean) => planRoute({ from: city(a), to: city(b), vehicle: m.params, connectors: m.connectors, maxDcKw: m.maxDcKw,
      socStartPct: 90, reservePct: 10, tempC: 0, personalFactor: 1, stations, now: new Date("2026-12-02T14:00:00Z"), fewerStops }).evpredict;
    const fast = go(false), few = go(true);
    assert.ok(fast.found && few.found, `${a}-${b}`);
    assert.ok(stops(few) <= stops(fast), `${a}-${b}: ${stops(few)} > ${stops(fast)}`);
    assert.ok(few.totalMinutes >= fast.totalMinutes - 1e-6, `${a}-${b}: fewer stops is faster`);
  }
});

test("hybrid correction: the TypeScript tree evaluator reproduces XGBoost", async () => {
  const { CORRECTION_MODEL, correctionRaw, correctionRatio, findVehicle, DEFAULT_PARTS } = await import("../src/index.ts");
  assert.ok(CORRECTION_MODEL.checks.length >= 10);
  for (const c of CORRECTION_MODEL.checks) assert.ok(Math.abs(correctionRaw(CORRECTION_MODEL, c.x) - c.ratio) < 1e-5, `${correctionRaw(CORRECTION_MODEL, c.x)} vs ${c.ratio}`);
  const p = findVehicle("kia-niro-ev-64")!.params;
  const r = correctionRatio(CORRECTION_MODEL, p, { parts: [{ ...DEFAULT_PARTS.highway, km: 300 }], tempC: -5, elevGainM: 0, elevLossM: 0 });
  const [lo, hi] = CORRECTION_MODEL.ratioClip;
  assert.ok(r >= lo && r <= hi);
});

test("hybrid model is chosen per driver only after J_sigma reliable trips and only when more accurate", async () => {
  const { replayHistory, generateTrips, DRIVER_PROFILES, findVehicle, num } = await import("../src/index.ts");
  const p = findVehicle("nissan-leaf-40")!.params, d = DRIVER_PROFILES[0];
  const few = replayHistory(p, generateTrips(p, d, { count: 4, seed: 3 }));
  assert.equal(few.hybrid.active, false);
  const many = replayHistory(p, generateTrips(p, d, { count: 40, seed: 3 }));
  assert.ok(many.hybrid.reliableTrips >= num("safetyMinTrips"));
  assert.equal(many.hybrid.active, many.hybrid.mapeHybridPct < many.hybrid.mapePhysicsPct);
});

test("route planner: the hybrid mode scales every edge by the ML correction", async () => {
  const { planRoute, findVehicle, UA_CITIES } = await import("../src/index.ts");
  const stations = JSON.parse(readFileSync(new URL("../../../artifacts/api-server/src/data/ua_stations.json", import.meta.url), "utf8"));
  const m = findVehicle("kia-niro-ev-64")!;
  const city = (id: string) => UA_CITIES.find((c) => c.id === id)!;
  const go = (hybrid: boolean) => planRoute({ from: city("kyiv"), to: city("lviv"), vehicle: m.params, connectors: m.connectors, maxDcKw: m.maxDcKw,
    socStartPct: 90, reservePct: 10, tempC: 0, personalFactor: 1, stations, now: new Date("2026-12-02T14:00:00Z"), hybrid }).evpredict;
  const a = go(false), b = go(true);
  assert.ok(a.found && b.found);
  assert.notEqual(a.energyKWh.toFixed(3), b.energyKWh.toFixed(3));
});

test("label search with A* finds the optimum: comparison with full enumeration on random graphs, with and without queues", async () => {
  const { idlePowerW, chargeTimeH: chargeH } = await import("../src/routing.ts");
  const { expectedWaitH, placeLoad, clockHour } = await import("../src/queue.ts");
  const p = findVehicle("nissan-leaf-40")!.params;
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const targets = [0.5, 0.6, 0.7, 0.8, 0.9, 1];
  let checked = 0, waited = 0;
  for (let k = 0; k < 120; k++) {
    // 7 nodes along a line, edges only forward, stations at the inner nodes
    const n = 7, nodes = Array.from({ length: n }, (_, i) => ({ id: `v${i}`, x: i * 60 + (i && i < n - 1 ? rnd() * 20 - 10 : 0), y: rnd() * 30 - 15, elevM: rnd() * 300,
      ...(i && i < n - 1 ? { chargerKW: [50, 100, 150][Math.floor(rnd() * 3)], places: 1 + Math.floor(rnd() * 3) } : {}) }));
    const edges = [] as { from: string; to: string; lengthKm: number; speedKmh: number }[];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n && j <= i + 3; j++) {
      const d = Math.hypot(nodes[j].x - nodes[i].x, nodes[j].y - nodes[i].y);
      edges.push({ from: nodes[i].id, to: nodes[j].id, lengthKm: d * (1 + rnd() * 0.3), speedKmh: d > 25 ? 90 : 50 });
    }
    const g = buildGraph(nodes, edges, true);
    const queue = k % 2 ? { load: 0.5, outage: 0, departureHour: Math.floor(rnd() * 24) } : undefined;
    const o = { tempC: -5, socStart: 0.6 + rnd() * 0.3, socMin: 0.1, socArriveMin: 0.1, chargeTargets: targets, personalFactor: 1, useHeuristic: true, vMaxKmh: 90, socTolerance: 0, queue };
    const r = plan(g, "v0", `v${n - 1}`, p, o);
    // full enumeration with the same transitions
    const cap = p.usableKWh * 1000;
    const eWh = (e: (typeof edges)[number]) => {
      const a = g.nodes.get(e.from)!, b = g.nodes.get(e.to)!;
      return segmentEnergyWh(p, { lengthM: e.lengthKm * 1000, speedMs: e.speedKmh / 3.6, gradePct: ((b.elevM - a.elevM) / (e.lengthKm * 1000)) * 100, tempC: o.tempC,
        stopsPerKm: e.lengthKm > num("highwayEdgeMinKm") ? num("edgeStopsHighway") : num("edgeStopsCity") }).energyWh;
    };
    const wait = (id: string) => { const v = g.nodes.get(id)!; return queue && v.places ? expectedWaitH(v.places, placeLoad(queue, clockHour(queue, Math.hypot(v.x, v.y) / 90))) : 0; };
    let best = Infinity;
    const go = (id: string, t: number, s: number, charged: boolean) => {
      if (t >= best) return;
      if (id === `v${n - 1}`) { if (s >= o.socArriveMin) best = t; return; }
      const v = g.nodes.get(id)!;
      if (v.chargerKW && !charged) {
        const w = wait(id), sw = s - (idlePowerW(p, o.tempC) * w) / cap;
        if (sw >= o.socMin) for (const tg of targets) if (tg > sw) go(id, t + w + chargeH(p, v.chargerKW, sw, tg), tg, true);
      }
      for (const e of g.adj.get(id)!) {
        const wh = eWh(e), s2 = Math.min(1, s - wh / cap);
        if (s2 >= o.socMin) go(e.to, t + e.lengthKm / e.speedKmh, s2, false);
      }
    };
    go("v0", 0, o.socStart, false);
    if (best === Infinity) { assert.equal(r.label, undefined); continue; }
    checked++;
    if (queue && labelToPlan(r.label, 0)!.steps.some((st) => st.waitH)) waited++;
    assert.ok(Math.abs(r.label!.timeH - best) < 1e-9, `graph ${k}: ${r.label!.timeH} vs ${best}`);
  }
  assert.ok(checked > 60, `${checked}`);
  assert.ok(waited > 10, `${waited}`);
});
