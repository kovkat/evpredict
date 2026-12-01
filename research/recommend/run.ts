// Experiment 4: do the route recommendations help.
// Same world as research/benchmark (real stations, Kyiv temperatures, hidden driving style,
// places that fail and get repaired), but the start charge varies, so part of the trips
// get only a risky plan or none. For those the driver either goes with what the planner gives
// or follows the first recommendation that makes the plan safe (slower highway, more charge
// before departure, other departure hour). With QUEUE set, trips that already have a safe plan
// check recommendations that shorten the trip (departure hour).
// Run: node --experimental-strip-types research/recommend/run.ts [trips] [seed]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import {
  type StationRecord, type DriverProfile, type VehicleParams, type Connector, type EvseStatus, type QueueScenario,
  type Adaptation, type RoutePlanRequest, type RoutePlanDetails, type ExecutionResult,
  DRIVER_PROFILES, VEHICLE_CATALOG, createRng, executePlan, generateTrips, haversineKm, labelToPlan, plan,
  safetyFromHistory, replayHistory, withStateOfHealth, num, list, withDefaultParams,
  stationPlaces, placeLoad, sampleWaitH, placeUp, planRouteDetailed, recommendRoute,
} from "../../lib/energy/src/index.ts";

const N = Number(process.argv[2] ?? 400);
const SEED = Number(process.argv[3] ?? 2026);
const QUEUE = process.env.QUEUE === undefined ? 0 : list("queueLoadLevels")[Number(process.env.QUEUE)];
const OUTAGE = Number(process.env.OUTAGE ?? 0);
const QWORLD = QUEUE > 0 || OUTAGE > 0;
// start charge, %: uniform in [SOC_MIN, SOC_MAX]
const [SOC_MIN, SOC_MAX] = (process.env.SOC ?? "40,90").split(",").map(Number);
const here = new URL(".", import.meta.url).pathname;
const NOW = new Date("2026-10-01T00:00:00Z");
const stations: StationRecord[] = JSON.parse(readFileSync(`${here}../stations/data/ua_stations.json`, "utf8"));
const stationById = new Map(stations.map((s) => [`s${s.id}`, s]));
const START_SHARES: number[] = JSON.parse(readFileSync(`${here}../params/results/queue_uk.json`, "utf8")).startShares;

const CITIES: [string, number, number][] = [
  ["Київ", 50.4501, 30.5234], ["Львів", 49.8397, 24.0297], ["Одеса", 46.4825, 30.7233], ["Харків", 49.9935, 36.2304],
  ["Дніпро", 48.4647, 35.0462], ["Житомир", 50.2547, 28.6587], ["Вінниця", 49.2331, 28.4682], ["Полтава", 49.5883, 34.5514],
  ["Суми", 50.9077, 34.7981], ["Чернігів", 51.4982, 31.2893], ["Умань", 48.7484, 30.2218], ["Рівне", 50.6199, 26.2516],
  ["Тернопіль", 49.5535, 25.5948], ["Хмельницький", 49.4229, 26.9871], ["Черкаси", 49.4444, 32.0598],
  ["Кропивницький", 48.5079, 32.2623], ["Миколаїв", 46.975, 31.9946], ["Запоріжжя", 47.8388, 35.1396],
  ["Івано-Франківськ", 48.9226, 24.7111], ["Луцьк", 50.7472, 25.3254], ["Чернівці", 48.2921, 25.9358],
];
const MONTH_TEMP = [-4, -3, 2, 9, 15, 19, 21, 20, 15, 9, 3, -2];
const FLEET = [
  { id: "nissan-leaf-40", soh: 85 }, { id: "chevrolet-bolt", soh: 90 }, { id: "kia-niro-ev-64", soh: 92 },
  { id: "tesla-model-3-sr", soh: 95 }, { id: "vw-id4-77", soh: 95 },
];
const RESERVE = num("arriveReserveDefaultPct");
const rows: Record<string, unknown>[] = [];
const rng = createRng(SEED);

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
  const socStart = Math.round(SOC_MIN + rng.next() * (SOC_MAX - SOC_MIN));
  const forecastTemp = tempC + rng.gauss() * 1.5;
  const vehicle: VehicleParams = withStateOfHealth(model.params, fleet.soh);
  const dRng = createRng(SEED * 19 + 7000 + trip);
  let departureHour = 0;
  for (let u = dRng.next(), h = 0; h < 24; h++) { u -= START_SHARES[h]; if (u <= 0 || h === 23) { departureHour = h + dRng.next(); break; } }

  const history = generateTrips(vehicle, driver, { count: 30, seed: SEED * 31 + 1000 + trip });
  const replay = replayHistory(vehicle, history);
  const k = replay.personalFactor, safety = safetyFromHistory(k, replay.ratios);

  // true state of places and power, as in research/benchmark
  const poweredCache = new Map<number, boolean>();
  const powered = (st: StationRecord) => {
    if (!poweredCache.has(st.id)) poweredCache.set(st.id, OUTAGE <= 0 || createRng(((SEED * 23 + 11000 + trip * 2) ^ Math.imul(st.id, 0x85ebca6b)) >>> 0).next() >= OUTAGE);
    return poweredCache.get(st.id)!;
  };
  const placeSeed = (st: StationRecord, i: number) => ((SEED * 7 + 5000 + trip * 2) ^ Math.imul(st.id * 8 + i, 0x9e3779b1)) >>> 0;
  const placesUp = (st: StationRecord, tH: number) => withDefaultParams(() => Array.from({ length: stationPlaces(st) }, (_, i) => placeUp(placeSeed(st, i), tH)));
  const live = (st: StationRecord, tH: number): EvseStatus[] =>
    !powered(st) ? Array(stationPlaces(st)).fill("UNKNOWN") : placesUp(st, tH).map((u) => (u ? "AVAILABLE" : "OUTOFORDER"));

  const req: RoutePlanRequest = {
    from: { id: "A", lat: a[1], lon: a[2] }, to: { id: "B", lat: b[1], lon: b[2] },
    vehicle, ratedVehicle: model.params, connectors: model.connectors as Connector[], maxDcKw: model.maxDcKw, maxAcKw: model.maxAcKw,
    socStartPct: socStart, reservePct: RESERVE, tempC: forecastTemp, personalFactor: k, roadFactors: replay.roadFactors, safetyFactor: safety,
    stations, now: NOW, status: (s) => live(s, 0),
    ...(QWORLD ? { queue: { load: QUEUE, outage: OUTAGE, departureHour } as QueueScenario } : {}),
  };

  // execute a plan in the true world; departure shift moves the queue profile and the status clock
  const run = (det: RoutePlanDetails, r: RoutePlanRequest, shiftH = 0): ExecutionResult | null => {
    if (!det.plan) return null;
    const nodeMap = new Map(det.nodes.map((n) => [n.id, n]));
    const t0 = Math.max(shiftH, 0);
    const replan = (from: string, soc: number, exclude: ReadonlySet<string>) => {
      const o = { ...det.options, socStart: soc, exclude };
      const r1 = plan(det.graph, from, "B", r.vehicle, o);
      if (r1.label) return labelToPlan(r1.label, r1.expanded);
      const r2 = plan(det.graph, from, "B", r.vehicle, { ...o, safetyFactor: 1, minWorkProb: 0, stationArrivalReserve: 0, chargeTargets: [...o.chargeTargets, 1] });
      return r2.label ? labelToPlan(r2.label, r2.expanded) : null;
    };
    const adapt: Adaptation = { replan, deviation: num("replanDeviation"),
      liveDown: (nid, tH) => { const st = stationById.get(nid); return !!st && powered(st) && !placesUp(st, t0 + tH).some(Boolean); } };
    const nRng = createRng(SEED * 13 + 9000 + trip);
    const q = r.queue;
    return executePlan(det.plan, det.graph, nodeMap, {
      vehicle, driver, tempC, headWindMs, circuity: num("circuity"),
      edgeNoise: () => 1 + 0.04 * nRng.gauss(),
      stationWorks: (nid, tH) => { const st = stationById.get(nid); return !!st && powered(st) && placesUp(st, t0 + tH).some(Boolean); },
      ...(q && QUEUE > 0 ? { waitH: (nid: string, tH: number) => {
        const st = stationById.get(nid);
        if (!st) return 0;
        const w = createRng(((SEED * 29 + 13000 + trip * 2) ^ Math.imul(st.id, 0xc2b2ae35)) >>> 0);
        return sampleWaitH(stationPlaces(st), placeLoad(q, q.departureHour + tH), w.next(), w.next());
      } } : {}),
    }, r.socStartPct / 100, RESERVE / 100, adapt);
  };

  const cur = planRouteDetailed(req);
  const o = cur.result.evpredict;
  const t1 = performance.now();
  const rec = recommendRoute(req, cur.result, "en");
  const recMs = performance.now() - t1;
  const asIs = run(cur, req);
  const ok = (x: ExecutionResult | null) => !!x && x.completed;
  const base = { trip, from: a[0], to: b[0], km: +(d * num("circuity")).toFixed(0), vehicle: model.id, driver: driver.id, tempC: +tempC.toFixed(1),
    socStart, goal: rec.goal, found: o.found, risky: o.risky, plannedMin: +o.totalMinutes.toFixed(1), checked: rec.checked, recMs: +recMs.toFixed(1),
    asIsCompleted: ok(asIs), asIsBelowReserve: asIs?.belowReserve ?? "", asIsTimeH: asIs?.timeH ?? "", asIsArriveSoc: asIs?.arriveSoc ?? "" };
  if (!rec.items.length) rows.push({ ...base, recId: "", rank: "" });
  // every recommendation is followed in a separate run of the same world; rank 0 is the one shown first
  rec.items.forEach((it, rank) => {
    const fReq: RoutePlanRequest = it.id === "route-speed" ? { ...req, highwayKmh: it.value }
      : it.id === "start-soc" ? { ...req, socStartPct: it.value }
      : { ...req, statusLeadH: Math.max(it.value, 0), queue: { ...req.queue!, departureHour: (((req.queue!.departureHour + it.value) % 24) + 24) % 24 },
          status: (s) => live(s, Math.max(it.value, 0)) };
    const f = run(planRouteDetailed(fReq), fReq, it.id === "departure" ? it.value : 0);
    rows.push({ ...base, recId: it.id, rank, recValue: it.value, recMakesSafe: it.makesSafe, recPlannedMin: +it.totalMinutes.toFixed(1),
      followedCompleted: ok(f), followedBelowReserve: f?.belowReserve ?? "", followedTimeH: f?.timeH ?? "", followedArriveSoc: f?.arriveSoc ?? "" });
  });
}

const OUT = process.env.OUT ?? `${here}results`;
mkdirSync(OUT, { recursive: true });
const TAG = (QWORLD ? `q${process.env.QUEUE ?? "none"}_o${Math.round(OUTAGE * 100)}_` : "") + `soc${SOC_MIN}-${SOC_MAX}_`;
const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
writeFileSync(`${OUT}/trips_${TAG}seed${SEED}.csv`, [keys.join(","), ...rows.map((r) => keys.map((k) => r[k] ?? "").join(","))].join("\n"));
const pct = (xs: unknown[], n: number) => +((100 * xs.length) / Math.max(n, 1)).toFixed(1);
const mean = (xs: number[]) => (xs.length ? +(xs.reduce((s, x) => s + x, 0) / xs.length).toFixed(1) : null);
const tripsAll = new Set(rows.map((r) => r.trip)).size;
const first = rows.filter((r) => r.rank === 0 || r.rank === "");
const reach = first.filter((r) => r.goal === "reach"), withRec = reach.filter((r) => r.recId);
const saved = (rs: Record<string, unknown>[]) => mean(rs.filter((r) => r.asIsCompleted && r.followedCompleted).map((r) => ((r.asIsTimeH as number) - (r.followedTimeH as number)) * 60));
const summary = {
  trips: tripsAll, reach: reach.length, reachWithRecommendation: withRec.length,
  reachFirstByAction: Object.fromEntries(["route-speed", "start-soc", "departure"].map((id) => [id, withRec.filter((r) => r.recId === id).length])),
  // trips without a safe plan: going as planned vs following the first recommendation
  withRecAsIsSuccessPct: pct(withRec.filter((r) => r.asIsCompleted), withRec.length),
  withRecFollowedSuccessPct: pct(withRec.filter((r) => r.followedCompleted), withRec.length),
  withRecAsIsBelowReservePct: pct(withRec.filter((r) => r.asIsBelowReserve === true), withRec.length),
  withRecFollowedBelowReservePct: pct(withRec.filter((r) => r.followedBelowReserve === true), withRec.length),
  reachNoRecommendation: reach.length - withRec.length,
  // trips with a safe plan: each kind of recommendation followed separately
  faster: Object.fromEntries(["route-speed", "start-soc", "departure"].map((id) => {
    const rs = rows.filter((r) => r.goal === "faster" && r.recId === id);
    return [id, { trips: rs.length, plannedSavedMin: mean(rs.map((r) => (r.plannedMin as number) - (r.recPlannedMin as number))), actualSavedMin: saved(rs),
      asIsSuccessPct: pct(rs.filter((r) => r.asIsCompleted), rs.length), followedSuccessPct: pct(rs.filter((r) => r.followedCompleted), rs.length) }];
  })),
  meanRecMs: mean(first.map((r) => r.recMs as number)),
};
writeFileSync(`${OUT}/summary_${TAG}seed${SEED}.json`, JSON.stringify(summary, null, 2));
console.log(summary);
