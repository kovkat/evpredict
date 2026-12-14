// Benchmark of the earlier version with station work probabilities (p_min = 0.5, T_f = 0.75 h, r = 0.1).
// The planner no longer uses these options: stations are filtered by state (status.ts, stationState).
// Experiment 2: route and charging recommendation, EVPredict vs the Dijkstra baseline.
// Real Ukrainian stations (Open Charge Map) and cities, Kyiv climate temperatures,
// hidden driving style and stations whose places fail and get repaired (status.ts).
// Scenario "live": planners with a status feed see the current OCPI status of every place and
// replan when a station ahead goes down; "nofeed": the same world, but no status is known.
// WORLD=ua adds relief (Copernicus DEM) and directional wind to the world,
// plus an EVPredict variant that knows the wind forecast and node elevations.
// Run: node --experimental-strip-types research/benchmark/run.ts [trips] [seed] [bias]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import {
  type StationRecord, type DriverProfile, type TripPlan, type VehicleParams, type Connector, type Graph, type CorridorNode,
  DRIVER_PROFILES, VEHICLE_CATALOG, buildCorridorGraph, buildGraph, createRng, executePlan, generateTrips, haversineKm,
  type Adaptation, labelToPlan, safetyFromHistory, plan, planBaseline, baselineWhPerKm, replayHistory, segmentEnergyWh, withStateOfHealth, num, list,
  UA_CITIES, type Wind, bearingDeg, headWindComponent, reliefEnergyWh, withDefaultParams, PARAMS,
  type QueueScenario, stationPlaces, placeLoad, sampleWaitH, type EvseStatus, placeUp, stationWorkProb,
} from "../../lib/energy/src/index.ts";

const N = Number(process.argv[2] ?? 400);
const SEED = Number(process.argv[3] ?? 2026);
// stress scenario: actual consumption above any forecast by this share
const BIAS = Number(process.argv[4] ?? 0);
// failed station penalty T_f, h
const TF = Number(process.env.TF ?? 0.75);
// world with relief and directional wind
const UA = process.env.WORLD === "ua";
// corridor policy: 30 -> 60 -> 100 km as in the app, or the first step only (CORRIDOR=fixed)
const FIXED = process.env.CORRIDOR === "fixed";
const WIDTHS = FIXED ? [list("corridorStepsKm")[0]] : list("corridorStepsKm");
// experiment 3: QUEUE = queueLoadLevels index or a share, OUTAGE = share of stations without power;
// adds the queue-aware planner "queue"
const QUEUE = process.env.QUEUE === undefined ? 0 : Number(process.env.QUEUE) < 1 && process.env.QUEUE.includes(".")
  ? Number(process.env.QUEUE) : list("queueLoadLevels")[Number(process.env.QUEUE)];
const OUTAGE = Number(process.env.OUTAGE ?? 0);
// WORLD_A: availability of places in the simulated world; the planner keeps its own value (0.773)
const WORLD_A = process.env.WORLD_A ? Number(process.env.WORLD_A) : null;
// COUNTRY=pl|de: charging network, regional capitals and climate of another country (research/abroad/prepare.py)
// ADVICE=1 adds "advice": the plan of "full", executed by a driver who follows advice en route (advice.ts)
const ADVICE = process.env.ADVICE === "1";
const TRIP_NOISE = Number(process.env.TRIPNOISE ?? 0);     // per-trip consumption spread, also in the history
const COUNTRY = process.env.COUNTRY ?? "ua";
// CLIMATE=norm: Kyiv monthly normals 1991-2020 (WMO 33345) instead of the rounded values below
const CLIMATE = process.env.CLIMATE ?? "";
const QWORLD = process.env.QUEUE !== undefined || process.env.OUTAGE !== undefined;
const TAG = (TRIP_NOISE ? `tn${Math.round(TRIP_NOISE * 100)}_` : "") + (ADVICE ? "advice_" : "") + (COUNTRY !== "ua" ? `${COUNTRY}_` : "") + (CLIMATE ? `clim${CLIMATE}_` : "") + (QWORLD ? `q${process.env.QUEUE ?? "none"}_o${Math.round(OUTAGE * 100)}_` : "") + (FIXED ? "fixed_" : "") + (UA ? "ua_" : "") + (BIAS ? `bias${Math.round(BIAS * 100)}_` : "") + (process.env.TF ? `tf${Math.round(TF * 100)}_` : "") + (WORLD_A !== null ? `wa${Math.round(WORLD_A * 1000)}_` : "");
const here = new URL(".", import.meta.url).pathname;
const NOW = new Date("2026-10-01T00:00:00Z");
const ABROAD: { cities: [string, number, number][]; monthTemp: number[] } | null =
  COUNTRY === "ua" ? null : JSON.parse(readFileSync(`${here}../abroad/data/${COUNTRY}.json`, "utf8"));
const snapshot: StationRecord[] = JSON.parse(readFileSync(ABROAD ? `${here}../abroad/data/${COUNTRY}_stations.json` : `${here}../stations/data/ua_stations.json`, "utf8"));
const stations = snapshot;
const stationById = new Map(stations.map((s) => [`s${s.id}`, s]));

const UA_CITY_LIST: [string, number, number][] = [
  ["Київ", 50.4501, 30.5234], ["Львів", 49.8397, 24.0297], ["Одеса", 46.4825, 30.7233], ["Харків", 49.9935, 36.2304],
  ["Дніпро", 48.4647, 35.0462], ["Житомир", 50.2547, 28.6587], ["Вінниця", 49.2331, 28.4682], ["Полтава", 49.5883, 34.5514],
  ["Суми", 50.9077, 34.7981], ["Чернігів", 51.4982, 31.2893], ["Умань", 48.7484, 30.2218], ["Рівне", 50.6199, 26.2516],
  ["Тернопіль", 49.5535, 25.5948], ["Хмельницький", 49.4229, 26.9871], ["Черкаси", 49.4444, 32.0598],
  ["Кропивницький", 48.5079, 32.2623], ["Миколаїв", 46.975, 31.9946], ["Запоріжжя", 47.8388, 35.1396],
  ["Івано-Франківськ", 48.9226, 24.7111], ["Луцьк", 50.7472, 25.3254], ["Чернівці", 48.2921, 25.9358],
];
const CITIES = ABROAD ? ABROAD.cities : UA_CITY_LIST;
// Kyiv monthly mean temperature, rounded; within 1 °C of the 1991-2020 normals of WMO station 33345
const UA_MONTH_TEMP = [-4, -3, 2, 9, 15, 19, 21, 20, 15, 9, 3, -2];
const MONTH_TEMP: number[] = ABROAD ? ABROAD.monthTemp
  : CLIMATE === "norm" ? JSON.parse(readFileSync(`${here}../abroad/data/ua_normals.json`, "utf8")).t : UA_MONTH_TEMP;
const FLEET: { id: string; soh: number }[] = [
  { id: "nissan-leaf-40", soh: 85 }, { id: "chevrolet-bolt", soh: 90 }, { id: "kia-niro-ev-64", soh: 92 },
  { id: "tesla-model-3-sr", soh: 95 }, { id: "vw-id4-77", soh: 95 },
];
const CIRCUITY = num("circuity"), SOC_START = 0.9, RESERVE = num("arriveReserveDefaultPct") / 100;
const HW_KM = num("highwayEdgeMinKm"), V_HW = num("edgeSpeedHighway");


type PlannerId = "naive" | "baseline" | "physics" | "personal" | "full" | "weather" | "queue" | "advice";
// PLANNERS=baseline,full,queue runs a subset
const PLANNERS: PlannerId[] = (["naive", "baseline", "physics", "personal", "full", ...(UA ? ["weather" as const] : []), ...(QWORLD ? ["queue" as const] : []), ...(ADVICE ? ["advice" as const] : [])] as PlannerId[])
  .filter((id) => !process.env.PLANNERS || process.env.PLANNERS.split(",").includes(id));
// session start hours (research/params/queue_uk.py) as departure hours
const START_SHARES: number[] = JSON.parse(readFileSync(`${here}../params/results/queue_uk.json`, "utf8")).startShares;
const cityElev = new Map(UA_CITIES.map((c) => [c.name, c.elevM]));
const rows: Record<string, unknown>[] = [];
const rng = createRng(SEED);
// TRIPS=a-b runs only trips a..b-1 of the same sequence; parts are written as trips_<tag>seed<seed>_part<a>.csv
// and joined by research/benchmark/join_parts.py (long runs on the dense German network)
const PART = process.env.TRIPS ? process.env.TRIPS.split("-").map(Number) : [0, N];
const PART_SUFFIX = process.env.TRIPS ? `_part${PART[0]}` : "";

for (let trip = 0; trip < N; trip++) {
  let a: (typeof CITIES)[number], b: (typeof CITIES)[number], d: number;
  do { a = CITIES[Math.floor(rng.next() * CITIES.length)]; b = CITIES[Math.floor(rng.next() * CITIES.length)]; d = haversineKm(a[1], a[2], b[1], b[2]); }
  while (a === b || d < 120 || d > 480);
  const fleet = FLEET[Math.floor(rng.next() * FLEET.length)];
  const model = VEHICLE_CATALOG.find((v) => v.id === fleet.id)!;
  const driver: DriverProfile = DRIVER_PROFILES[Math.floor(rng.next() * DRIVER_PROFILES.length)];
  const month = Math.floor(rng.next() * 12);
  const tempC = MONTH_TEMP[month] + rng.gauss() * 3;
  const headWindMs = rng.gauss() * 2.5;
  const truthVehicle: VehicleParams = withStateOfHealth(model.params, fleet.soh);
  const knownVehicle = truthVehicle;                       // EVPredict user entered SoH

  // ua world: true wind N(0, 2.5) m/s per component, forecast error N(0, 1) m/s;
  // separate generator so trips match the base world
  const wRng = createRng(SEED * 17 + 3000 + trip);
  const vec = (x: number, y: number): Wind => ({ speedMs: Math.hypot(x, y), fromDeg: ((Math.atan2(x, y) * 180) / Math.PI + 360) % 360 });
  const [wx, wy] = [wRng.gauss() * 2.5, wRng.gauss() * 2.5];
  const trueWind = vec(wx, wy), forecastWind = vec(wx + wRng.gauss(), wy + wRng.gauss());
  const elevA = UA ? cityElev.get(a[0]) ?? 0 : 0, elevB = UA ? cityElev.get(b[0]) ?? 0 : 0;

  // departure hour from session start shares, separate generator
  const dRng = createRng(SEED * 19 + 7000 + trip);
  let departureHour = 0;
  for (let u = dRng.next(), h = 0; h < 24; h++) { u -= START_SHARES[h]; if (u <= 0 || h === 23) { departureHour = h + dRng.next(); break; } }
  const queueScenario: QueueScenario = { load: QUEUE, outage: OUTAGE, departureHour };

  const placeA = { id: "A", lat: a[1], lon: a[2], elevM: elevA }, placeB = { id: "B", lat: b[1], lon: b[2], elevM: elevB };
  type Corridor = { km: number; graph: Graph; nodes: CorridorNode[]; nodeMap: Map<string, CorridorNode> };
  const corridors = new Map<number, Corridor>();
  const corridor = (km: number): Corridor => {
    if (!corridors.has(km)) {
      // edges capped at 450 km
      const { graph, nodes } = buildCorridorGraph(placeA, placeB, stations, { corridorKm: km, circuity: CIRCUITY, maxEdgeKm: 450,
        highwayKmh: V_HW, connectors: model.connectors as Connector[], vehicleMaxDcKw: model.maxDcKw, now: NOW });
      corridors.set(km, { km, graph, nodes, nodeMap: new Map(nodes.map((n) => [n.id, n])) });
    }
    return corridors.get(km)!;
  };

  // EVPredict personalization: 30 previous trips of this driver
  const history = generateTrips(truthVehicle, driver, { count: 30, seed: SEED * 31 + 1000 + trip, ...(TRIP_NOISE ? { noisePct: TRIP_NOISE * 100 } : {}) });
  const tripFactor = TRIP_NOISE ? Math.max(0.5, 1 + TRIP_NOISE * createRng(SEED * 37 + 11000 + trip).gauss()) : 1;
  const replay = replayHistory(knownVehicle, history);
  const k = replay.personalFactor;
  const safety = safetyFromHistory(k, replay.ratios);
  const forecastTemp = tempC + rng.gauss() * 1.5;          // weather forecast error
  if (trip < PART[0] || trip >= PART[1]) continue;         // TRIPS=a-b: only this range (all draws above are still made)

  // baseline: constant consumption of this car (SoH known) at 90 km/h and the forecast temperature,
  // without personalization, margins or station status
  const rated = baselineWhPerKm(knownVehicle, forecastTemp);

  const kRoad = replay.roadFactors;
  // conditions: planner knows wind per edge and node elevations
  const physicsEdge = (nodeMap: Map<string, CorridorNode>, k_: number | "road", conditions = false) =>
    (e: { from: string; to: string; lengthKm: number; speedKmh: number }) => {
      const u = nodeMap.get(e.from)!, v = nodeMap.get(e.to)!;
      const dh = conditions ? v.elevM - u.elevM : 0;
      return (segmentEnergyWh(knownVehicle, { lengthM: e.lengthKm * 1000, speedMs: e.speedKmh / 3.6, gradePct: 0, tempC: forecastTemp,
        headWindMs: conditions ? headWindComponent(forecastWind, bearingDeg(u, v)) : undefined,
        stopsPerKm: e.lengthKm > HW_KM ? num("edgeStopsHighway") : num("edgeStopsCity") }).energyWh
        + (conditions ? reliefEnergyWh(knownVehicle, Math.max(dh, 0), Math.max(-dh, 0)) : 0))
        * (k_ === "road" ? (e.lengthKm > HW_KM ? kRoad.highway : kRoad.city) : k_);
    };
  const common = { tempC: forecastTemp, socStart: SOC_START, socMin: RESERVE, socArriveMin: RESERVE,
    chargeTargets: list("chargeTargets"), useHeuristic: true, vMaxKmh: num("heuristicSpeed") };
  type EvId = Exclude<PlannerId, "baseline" | "naive">;
  // planners that use station status: full, weather, queue
  const usesStatus = (id: PlannerId) => id === "full" || id === "weather" || id === "queue";
  // feed: status of station places at a moment after departure (or all UNKNOWN without a feed)
  type Feed = (nid: string, tH: number) => EvseStatus[];
  const optionsFor = (id: EvId, c: Corridor, feed?: Feed, tNow = 0): Parameters<typeof plan>[4] => {
    // status snapshot at planning time, propagated to the arrival time by the Markov model
    const snap = new Map<string, EvseStatus[]>();
    const outage = id === "queue" ? OUTAGE : 0;
    const workProb = feed ? (nid: string, hoursAhead: number) => {
      if (!snap.has(nid)) snap.set(nid, feed(nid, tNow));
      return stationWorkProb(snap.get(nid)!, hoursAhead, outage);
    } : undefined;
    const status = { workProb, minWorkProb: 0.5, failurePenaltyH: TF, stationArrivalReserve: 0.1 };
    return ({
      physics: { ...common, personalFactor: 1, edgeEnergy: physicsEdge(c.nodeMap, 1) },
      personal: { ...common, personalFactor: k, edgeEnergy: physicsEdge(c.nodeMap, "road"), safetyFactor: safety },
      full: { ...common, personalFactor: k, edgeEnergy: physicsEdge(c.nodeMap, "road"), safetyFactor: safety, ...status },
      weather: { ...common, personalFactor: k, edgeEnergy: physicsEdge(c.nodeMap, "road", true), safetyFactor: safety, ...status },
      queue: { ...common, personalFactor: k, edgeEnergy: physicsEdge(c.nodeMap, "road"), safetyFactor: safety, ...status, queue: queueScenario },
    })[id];
  };
  // risky fallback only in the widest corridor, as in the app
  const fallback = (c: Corridor, o: Parameters<typeof plan>[4], src: string) => {
    const r2 = plan(c.graph, src, "B", knownVehicle, { ...o, safetyFactor: 1, minWorkProb: 0, stationArrivalReserve: 0, chargeTargets: o.chargeTargets });
    return r2.label ? { ...labelToPlan(r2.label, r2.expanded)!, risky: true } : null;
  };
  const withFallback = (c: Corridor, o: Parameters<typeof plan>[4], src = "A") => {
    const r = plan(c.graph, src, "B", knownVehicle, o);
    return r.label ? { ...labelToPlan(r.label, r.expanded)!, risky: false } : fallback(c, o, src);
  };
  const baselineOpts = { whPerKm: rated, socStart: SOC_START, socMin: RESERVE, chargeTo: num("baselineChargeTo") };
  type Chosen = { pl: (TripPlan & { risky?: boolean }) | null; c: Corridor; ms: number };
  // same corridor policy for all planners: narrowest corridor with a plan
  const choose = (id: PlannerId, feed?: Feed): Chosen => {
    const t0 = performance.now();
    let last: Chosen | null = null;
    for (const [i, km] of WIDTHS.entries()) {
      const c = corridor(km);
      if (id === "baseline") {
        const pl = planBaseline(c.graph, "A", "B", knownVehicle, baselineOpts);
        last = { pl, c, ms: 0 };
        if (pl) break;
      } else if (id !== "naive") {
        const o = optionsFor(id, c, feed), r = plan(c.graph, "A", "B", knownVehicle, o);
        if (r.label) { last = { pl: { ...labelToPlan(r.label, r.expanded)!, risky: false }, c, ms: 0 }; break; }
        last = { pl: i === WIDTHS.length - 1 ? fallback(c, o, "A") : null, c, ms: 0 };
      }
    }
    return { ...last!, ms: performance.now() - t0 };
  };
  // naive: fastest path A -> B without charging stops
  const directKm = d * CIRCUITY;
  const first = corridor(WIDTHS[0]);
  const naiveGraph = buildGraph([first.nodes[0], first.nodes[1]], [{ from: "A", to: "B", lengthKm: directKm, speedKmh: V_HW }], true);
  const fixedPlan = (id: PlannerId): Chosen => id === "naive"
    ? { pl: { steps: [{ node: "A" }, { node: "B" }], plannedTimeH: directKm / V_HW, plannedArriveSoc: SOC_START - (directKm * rated) / (knownVehicle.usableKWh * 1000), expanded: 0 }, c: first, ms: 0 }
    : choose(id);
  const shared = Object.fromEntries(PLANNERS.filter((id) => !usesStatus(id) && id !== "advice").map((id) => [id, fixedPlan(id)])) as Record<PlannerId, Chosen>;

  // true state of station places: the same for both scenarios, all planners and corridor widths;
  // each place alternates between working and failed periods (default parameters, PARAM_OVERRIDES change only the planner)
  const poweredCache = new Map<string, boolean>();
  const powered = (st: StationRecord) => {
    const key = `s${st.id}`;
    if (!poweredCache.has(key)) poweredCache.set(key, OUTAGE <= 0 || createRng(((SEED * 23 + 11000 + trip * 2) ^ Math.imul(st.id, 0x85ebca6b)) >>> 0).next() >= OUTAGE);
    return poweredCache.get(key)!;
  };
  const placeSeed = (st: StationRecord, i: number) => ((SEED * 7 + 5000 + trip * 2) ^ Math.imul(st.id * 8 + i, 0x9e3779b1)) >>> 0;
  const placesUp = (st: StationRecord, tH: number) => withDefaultParams(() => {
    if (WORLD_A !== null) (PARAMS as Record<string, { value: unknown }>).placeAvailability.value = WORLD_A;   // restored by withDefaultParams
    return Array.from({ length: stationPlaces(st) }, (_, i) => placeUp(placeSeed(st, i), tH));
  });
  const stationWorks = (nid: string, tH: number) => {
    const st = stationById.get(nid);
    return !!st && powered(st) && placesUp(st, tH).some(Boolean);
  };
  // OCPI feed: stations without power are offline (UNKNOWN)
  const liveFeed: Feed = (nid, tH) => {
    const st = stationById.get(nid);
    if (!st) return [];
    if (!powered(st)) return Array(stationPlaces(st)).fill("UNKNOWN");
    return placesUp(st, tH).map((u) => (u ? "AVAILABLE" : "OUTOFORDER"));
  };
  const noFeed: Feed = (nid) => { const st = stationById.get(nid); return st ? Array(stationPlaces(st)).fill("UNKNOWN") : []; };

  for (const scenario of ["live", "nofeed"] as const) {
    const feed = scenario === "live" ? liveFeed : noFeed;
    const chosen = { ...shared } as Record<PlannerId, Chosen>;
    for (const id of PLANNERS) if (usesStatus(id)) chosen[id] = choose(id, feed);
    if (ADVICE) chosen.advice = chosen.full ?? choose("full", feed);
    // replanning in the same corridor: on station failure for all, on SoC deviation and live status for planners with a feed
    const adaptFor = (idIn: PlannerId): Adaptation | undefined => {
      const c = chosen[idIn].c;
      // "advice" replans as "full" and also follows advice computed with what the planner knows
      if (idIn === "advice") return { ...adaptFor("full")!, advise: { vehicle: knownVehicle, tempC: forecastTemp,
        speedKmh: num("edgeSpeedHighway"), arrivalReserve: 0.1 } };
      const id = idIn;
      return id === "naive" ? undefined : id === "baseline"
        ? { replan: (from, soc, exclude) => planBaseline(c.graph, from, "B", knownVehicle, { ...baselineOpts, socStart: soc, exclude }) }
        : { replan: (from, soc, exclude, tH) => withFallback(c, { ...optionsFor(id, c, usesStatus(id) ? feed : undefined, tH), socStart: soc, exclude }, from),
            deviation: usesStatus(id) ? num("replanDeviation") : undefined,
            ...(usesStatus(id) && scenario === "live" ? { liveDown: (nid: string, tH: number) => {
              const st = stationById.get(nid);
              return !!st && powered(st) && !placesUp(st, tH).some(Boolean);
            } } : {}) };
    };
    // true queue wait from the M/G/c model at actual arrival time
    const waitH = QWORLD && QUEUE > 0 ? (nid: string, elapsedH: number) => {
      const st = stationById.get(nid);
      if (!st) return 0;
      const r = createRng(((SEED * 29 + 13000 + trip * 2) ^ Math.imul(st.id, 0xc2b2ae35)) >>> 0);
      return sampleWaitH(stationPlaces(st), placeLoad(queueScenario, departureHour + elapsedH), r.next(), r.next());
    } : undefined;
    for (const id of PLANNERS) {
      const { pl, c, ms } = chosen[id];
      const nRng = createRng(SEED * 13 + 9000 + trip);                // same noise for all planners
      if (!pl) { rows.push({ trip, scenario, planner: id, planFound: false, corridorKm: null, planMs: ms }); continue; }
      const res = executePlan(pl, id === "naive" ? naiveGraph : c.graph, c.nodeMap, {
        vehicle: truthVehicle, driver, tempC, headWindMs, circuity: CIRCUITY, ...(UA ? { wind: trueWind, relief: true } : {}),
        edgeNoise: () => (1 + BIAS) * tripFactor * (1 + 0.04 * nRng.gauss()), stationWorks, ...(waitH ? { waitH } : {}),
      }, SOC_START, RESERVE, adaptFor(id));
      rows.push({ trip, scenario, planner: id, planFound: true, from: a[0], to: b[0], km: d * CIRCUITY, vehicle: model.id, driver: driver.id,
        tempC: +tempC.toFixed(1), stations: c.nodes.length - 2, corridorKm: id === "naive" ? null : c.km, planMs: +ms.toFixed(2),
        k: +k.toFixed(3), safety: +safety.toFixed(3), ...(res.advised !== undefined ? { advised: res.advised } : {}),
        // arrival time error: actual minus planned without risk penalties
        ...(QWORLD ? { departureHour: +departureHour.toFixed(2), etaErrorMin: res.completed ? (res.timeH - (pl.plannedEtaH ?? pl.plannedTimeH)) * 60 : null } : {}),
        risky: pl.risky ?? false, kHighway: +kRoad.highway.toFixed(3), plannedStops: pl.steps.filter((s) => s.chargeTo !== undefined).length, plannedTimeH: pl.plannedTimeH, plannedArriveSoc: pl.plannedArriveSoc,
        expanded: pl.expanded, ...res, arrivalErrorPp: res.completed ? (res.arriveSoc - pl.plannedArriveSoc) * 100 : null });
    }
  }
}

// OUT overrides the results folder
const OUT = process.env.OUT ?? `${here}results`;
mkdirSync(OUT, { recursive: true });
const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
writeFileSync(`${OUT}/trips_${TAG}seed${SEED}${PART_SUFFIX}.csv`, [keys.join(","), ...rows.map((r) => keys.map((k) => r[k] ?? "").join(","))].join("\n"));

// summary
const summary: Record<string, unknown>[] = [];
for (const scenario of ["live", "nofeed"]) for (const planner of PLANNERS) {
  const rs = rows.filter((r) => r.scenario === scenario && r.planner === planner);
  const found = rs.filter((r) => r.planFound);
  const ok = found.filter((r) => r.completed);
  const both = rows.filter((r) => r.scenario === scenario && r.planner === "baseline" && r.completed).map((r) => r.trip);
  const common = ok.filter((r) => both.includes(r.trip as number) && rows.some((x) => x.scenario === scenario && x.trip === r.trip && x.planner === "full" && x.completed));
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(xs.length, 1);
  summary.push({ scenario, planner, trips: rs.length,
    planFoundPct: (100 * found.length) / rs.length,
    riskyPlanPct: (100 * found.filter((r) => r.risky).length) / rs.length,
    strandedPct: (100 * found.filter((r) => !r.completed).length) / Math.max(found.length, 1),
    belowReservePct: (100 * found.filter((r) => r.belowReserve).length) / Math.max(found.length, 1),
    successPct: (100 * ok.length) / rs.length,
    meanTimeH_common: mean(common.map((r) => r.timeH as number)),
    meanAbsArrivalErrPp: mean(ok.map((r) => Math.abs(r.arrivalErrorPp as number))),
    meanStops: mean(found.map((r) => r.chargeStops as number)),
    ...(QWORLD ? { meanWaitMin: 60 * mean(found.map((r) => (r.waitH as number) ?? 0)), meanTimeH_completed: mean(ok.map((r) => r.timeH as number)),
      meanAbsEtaErrMin: mean(ok.map((r) => Math.abs(r.etaErrorMin as number))), meanEtaBiasMin: mean(ok.map((r) => r.etaErrorMin as number)) } : {}),
    failedStationsPerTrip: mean(found.map((r) => r.failedStations as number)),
    replansPerTrip: mean(found.map((r) => r.replans as number)),
    // corridor width with a plan and search time
    ...Object.fromEntries(WIDTHS.map((w) => [`foundAt${w}kmPct`, (100 * found.filter((r) => r.corridorKm === w).length) / rs.length])),
    noPlanPct: (100 * (rs.length - found.length)) / rs.length,
    meanPlanMs: mean(rs.map((r) => (r.planMs as number) ?? 0)) });
}
if (!PART_SUFFIX) writeFileSync(`${OUT}/summary_${TAG}seed${SEED}.json`, JSON.stringify(summary, null, 2));
console.table(summary.map((s) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, typeof v === "number" ? +v.toFixed(2) : v]))));
